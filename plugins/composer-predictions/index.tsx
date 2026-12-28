import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Plugin,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { MessageSquareText, X } from "@inf.codes/ui/components/icons";
import {
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { EmptyHintTarget } from "../chat-composer/empty-hint";
import { previewActivity } from "../chat-renderer/preview-activity";
import { useChatComposer, useChatSurface } from "../chats/model";
import { pluginId as limits, readSettings } from "../concurrency-limit/limits";
import { useChatVisible } from "../workbench/context";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  type Configuration,
  configuration,
  connected,
  modelId,
  plugin,
  scopeOf,
  suggestion,
} from "./model";
import { PredictionSettings } from "./settings";

function subscribe(whenChanged: () => void) {
  const unsubscribe = previewActivity.subscribe(whenChanged);
  document.addEventListener("visibilitychange", whenChanged);
  window.addEventListener("focus", whenChanged);
  window.addEventListener("blur", whenChanged);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", whenChanged);
    window.removeEventListener("focus", whenChanged);
    window.removeEventListener("blur", whenChanged);
  };
}

type Target = NonNullable<React.ContextType<typeof EmptyHintTarget>>;
type Props = {
  offer: Target;
  dispatch: Dispatch;
  nodeId: string;
  scope: string;
  id: string;
  turnId: string;
  revision: number;
  change: number;
  changedGeneration?: string;
  identity: string;
};

// In an ambiguous transport failure, subsequent visits may read the owner
// but must not replay the mutation. Keep only opaque context identifiers.
const uncertain = new Set<string>();
function remember(key: string) {
  if (uncertain.size >= 256)
    uncertain.delete(uncertain.values().next().value ?? "");
  uncertain.add(key);
}

const VisiblePrediction = memo(function VisiblePrediction(props: Props) {
  const visible = useSyncExternalStore(
    subscribe,
    () => !document.hidden && document.hasFocus() && !previewActivity.active(),
    () => false,
  );
  return visible ? <Prediction {...props} /> : null;
});

function Prediction({
  offer,
  dispatch,
  nodeId,
  scope,
  id,
  turnId,
  revision,
  change,
  changedGeneration,
  identity,
}: Props) {
  const { t } = useTranslation(plugin);
  const [ready, setReady] = useState<ReturnType<typeof suggestion>>();
  const initial = useRef(change);
  const latest = useRef(0);
  const pending = useRef(false);
  const observed = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(async () => {
      if (document.hidden || !document.hasFocus() || previewActivity.active())
        return;
      const token = ++latest.current;
      const payload = { id, turnId, scope, revision };
      const read = uncertain.has(identity);
      pending.current = !read;
      try {
        const result = await dispatch(nodeId, {
          plugin,
          action: read ? "show" : "ensure",
          payload: read ? payload : { ...payload, requestId },
        });
        if (latest.current !== token) return;
        pending.current =
          !read && isObject(result) && result.status === "generating";
        observed.current =
          isObject(result) && typeof result.generation === "string"
            ? result.generation
            : undefined;
        setReady(suggestion(result));
      } catch (error) {
        if (
          error === "outcome_unknown" ||
          (error instanceof Error && error.message === "outcome_unknown")
        )
          remember(identity);
        if (latest.current === token) pending.current = false;
      }
    }, 450);
    function stop() {
      clearTimeout(timer);
      latest.current++;
      if (pending.current) {
        pending.current = false;
        void dispatch(nodeId, {
          plugin,
          action: "cancel",
          payload: { id, scope, requestId },
        }).catch(() => {});
      }
    }
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [nodeId, dispatch, id, turnId, scope, revision, identity]);

  // Skip another chat's invalidation. After a gap or an in-flight reply,
  // read only the open chat to reconcile any changes we might have missed.
  useLayoutEffect(() => {
    if (initial.current === change) return;
    const contiguous = initial.current + 1 === change;
    initial.current = change;
    if (
      !latest.current ||
      (contiguous &&
        observed.current &&
        changedGeneration &&
        observed.current !== changedGeneration)
    )
      return;
    observed.current = undefined;
    const token = ++latest.current;
    setReady(undefined);
    void dispatch(nodeId, {
      plugin,
      action: "show",
      payload: { id, turnId, scope, revision },
    }).then(
      (result) => {
        if (latest.current !== token) return;
        if (isObject(result) && result.status !== "generating")
          pending.current = false;
        observed.current =
          isObject(result) && typeof result.generation === "string"
            ? result.generation
            : undefined;
        setReady(suggestion(result));
      },
      () => {},
    );
  }, [
    change,
    changedGeneration,
    dispatch,
    id,
    nodeId,
    revision,
    scope,
    turnId,
  ]);

  useLayoutEffect(() => {
    if (!ready) return;
    const { text, generation } = ready;
    const dismissed = JSON.stringify([identity, generation]);
    if (uncertain.has(dismissed)) return;
    offer({
      text,
      description: t("announce", { text }),
      dismiss() {
        latest.current++;
        setReady(undefined);
        remember(dismissed);
        void dispatch(nodeId, {
          plugin,
          action: "dismiss",
          payload: { id, scope, generation },
        }).catch(() => {});
      },
      render: (accept, dismiss) => (
        <div
          data-composer-prediction=""
          className="pointer-events-none absolute inset-x-0 top-0 flex min-w-0 items-center gap-2 pl-2 text-muted-foreground select-none"
        >
          <span
            aria-hidden="true"
            dir="auto"
            className="min-w-0 truncate text-(length:--text-message) leading-6 text-foreground/60"
          >
            {text}
          </span>
          <div className="flex h-9 shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={t("accept")}
              title={t("accept")}
              className="flex h-9 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={accept}
            >
              <span className="rounded border border-foreground/15 px-1.5 text-xs leading-5 whitespace-nowrap">
                <span className="pointer-coarse:hidden">Tab / →</span>
                <span className="hidden pointer-coarse:inline">
                  {t("swipe")} →
                </span>
              </span>
            </button>
            <button
              type="button"
              aria-label={t("dismiss")}
              title={t("dismiss")}
              className="pointer-events-auto grid size-8 place-items-center rounded-lg outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onPointerDown={(event) => event.preventDefault()}
              onClick={dismiss}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ),
    });
    return () => offer(undefined);
  }, [dispatch, id, identity, nodeId, offer, ready, scope, t]);
  return null;
}

function OpenComposer(context: PluginContext) {
  const { nodeId, id, online, locked } = useChatComposer();
  const offer = useContext(EmptyHintTarget);
  if (!offer || !id || locked || !online) return null;
  const snapshot = context.state.nodes[nodeId]?.snapshot?.plugins;
  const config = configuration(snapshot?.[plugin]);
  if (!config?.enabled || (isObject(snapshot?.secrets) && snapshot.secrets[id]))
    return null;
  if (context.state.catalog.get(limits)?.status === "enabled") {
    const policy = readSettings(snapshot?.[limits]);
    if (policy?.globalLimit === 0 || policy?.overrides.get(nodeId) === 0)
      return null;
  }
  return (
    <Current
      {...context}
      offer={offer}
      id={id}
      nodeId={nodeId}
      config={config}
    />
  );
}

function Current({
  state,
  dispatch,
  offer,
  id,
  nodeId,
  config,
}: PluginContext & {
  offer: Target;
  id: string;
  nodeId: string;
  config: Configuration;
}) {
  const { delivery, chat, selected } = useChatSurface();
  const chatVisible = useChatVisible();
  const service = useChatService();
  if (
    !chatVisible ||
    selected?.subagent ||
    !chat ||
    chat.item.archived ||
    chat.item.messageCount < 2
  )
    return null;
  const turn = service?.turn(state, nodeId, id);
  if (
    turn?.status !== "completed" ||
    turn.error ||
    turn.question ||
    turn.permissions.length ||
    turn.runningCommands?.length ||
    turn.subagents?.some(
      (agent) => agent.status === "running" || agent.status === "waiting",
    )
  )
    return null;
  const choice = delivery?.selector?.choice;
  if (
    !config.selection &&
    (choice?.provider !== turn.choice.provider ||
      choice.model !== turn.choice.model)
  )
    return null;
  const { provider, model } = config.selection ?? turn.choice;
  if (!connected(state, nodeId, provider) || !modelId(model)) return null;
  const scope = scopeOf(state, nodeId);
  if (!scope) return null;
  const identity = JSON.stringify([
    scope,
    nodeId,
    id,
    turn.id,
    chat.item.messageCount,
    config.revision,
    provider,
    model,
  ]);
  return (
    <VisiblePrediction
      key={identity}
      identity={identity}
      offer={offer}
      dispatch={dispatch}
      nodeId={nodeId}
      scope={scope}
      id={id}
      turnId={turn.id}
      revision={config.revision}
      change={config.change}
      changedGeneration={config.changedGeneration}
    />
  );
}

export default {
  id: plugin,
  optional: true,
  slot: "chat-composer.actions",
  Component: OpenComposer,
  settings: [
    {
      id: "predictions",
      title: { ru: ru.title, en: en.title },
      icon: <MessageSquareText aria-hidden="true" />,
      Component: PredictionSettings,
    },
  ],
} satisfies Plugin;
