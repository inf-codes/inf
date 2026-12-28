import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  PluginSlot,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { active as activeTurn } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  CornerLeftUp,
  MessagesSquare,
  PencilLine,
  Plus,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  type ContextType,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { groupScopes } from "../groups";
import { ActivityButton } from "../workbench/activity";
import { useChatNavigation } from "../workbench/context";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { Mascot } from "./mascot";
import {
  activeChat,
  blankDraft,
  type ChatRow,
  ComposerContext,
  canSend,
  chats,
  type Delivery,
  type Draft,
  DraftContext,
  draftKey,
  SteerContext,
  SurfaceContext,
  steerDraft,
  submitDraft,
  targets,
} from "./model";

export function Rename({ chat, close }: { chat: ChatRow; close: () => void }) {
  const { t } = useTranslation("chats");
  const [title, setTitle] = useState(chat.item.title);
  const [status, setStatus] = useState<
    "idle" | "saving" | "unknown" | "failed"
  >("idle");
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const saving = status === "saving";
  const tooLong = Array.from(title.trim()).length > 240;
  const disabled =
    !chat.online || saving || tooLong || !title.trim() || status === "unknown";

  async function submit() {
    if (disabled) return;
    setStatus("saving");
    try {
      await chat.call("rename", { id: chat.item.id, title: title.trim() });
      close();
    } catch (reason) {
      setStatus(reason === "outcome_unknown" ? "unknown" : "failed");
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={input}
        className="max-h-[85dvh] overflow-y-auto overscroll-contain border border-transparent motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle>{t("rename")}</DialogTitle>
          <DialogDescription>
            {t("renameOn", { node: chat.nodeId })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor={titleId}>{t("chatTitle")}</Label>
            <Input
              id={titleId}
              ref={input}
              required
              autoComplete="off"
              disabled={saving}
              className="h-10 sm:h-8"
              value={title}
              aria-invalid={tooLong}
              onChange={(event) => setTitle(event.target.value)}
            />
            {tooLong && (
              <p role="alert" className="text-sm text-destructive">
                {t("titleLimit")}
              </p>
            )}
          </div>
          {!chat.online && (
            <p role="status">{t("disconnected", { node: chat.nodeId })}</p>
          )}
          {(status === "unknown" || status === "failed") && (
            <p role="alert" className="text-destructive">
              {t(status === "unknown" ? "unknownEdit" : "editError")}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              className="min-h-10 sm:min-h-8"
              type="button"
              variant="outline"
              disabled={saving}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            <Button
              className="min-h-10 sm:min-h-8"
              type="submit"
              disabled={disabled}
            >
              {t(saving ? "saving" : "save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameButton({ chat }: { chat: ChatRow }) {
  const { t } = useTranslation("chats");
  const [editing, setEditing] = useState(false);
  return (
    <>
      <ActivityButton
        compact
        icon={PencilLine}
        label={t("rename")}
        disabled={!chat.online}
        onClick={() => setEditing(true)}
      />
      {editing && <Rename chat={chat} close={() => setEditing(false)} />}
    </>
  );
}

function useToolbar({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("chats");
  const { selected, select } = useChatNavigation();
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const chat = useMemo(() => activeChat(list, selected), [list, selected]);
  const title = chat?.item.title ?? t(selected ? "loading" : "newChat");
  return { t, selected, select, chat, title };
}

function Toolbar(context: PluginContext) {
  const { state } = context;
  const { t, selected, select, chat, title } = useToolbar(context);
  const service = useChatService();
  if (selected?.subagent) {
    return (
      <Button
        variant="ghost"
        className="h-10 min-w-0 shrink justify-start gap-2 px-2 text-(length:--text-ui) md:h-8"
        onClick={() => select({ nodeId: selected.nodeId, id: selected.id })}
      >
        <CornerLeftUp className="size-3.5" aria-hidden="true" />
        <span className="sr-only">{t("parentChat")} </span>
        <span dir="auto" className="truncate">
          {title}
        </span>
      </Button>
    );
  }
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      data-tauri-drag-region=""
    >
      {chat && chat.item.messageCount > 0 && (
        <Mascot
          compact
          status={
            chat.online
              ? service?.turn(state, chat.nodeId, chat.item.id)?.status
              : undefined
          }
        />
      )}
      <h1
        className="line-clamp-2 text-(length:--text-message) leading-tight font-medium [overflow-wrap:anywhere] md:block md:truncate"
        title={title}
        dir="auto"
        data-tauri-drag-region=""
      >
        {title}
      </h1>
    </div>
  );
}

function ChatActions(context: PluginContext) {
  const { t, selected, select, chat, title } = useToolbar(context);
  const groupOf = useMemo(() => groupScopes(context.state), [context.state]);
  if (selected?.subagent) return null;
  return (
    <>
      {chat && (
        <p
          dir="auto"
          aria-hidden="true"
          className="order-first px-3 py-2 text-(length:--text-ui) text-muted-foreground [overflow-wrap:anywhere] md:hidden"
        >
          {title}
        </p>
      )}
      {chat && !chat.item.archived && (
        <RenameButton
          key={draftKey(selected, groupOf(chat.nodeId))}
          chat={chat}
        />
      )}
      <ActivityButton
        compact
        icon={Plus}
        label={t("newChat")}
        onClick={() => select(null)}
      />
    </>
  );
}

type Target = {
  nodeId?: string;
  projects?: Record<string, string | undefined>;
};

function Editor({ state, dispatch }: PluginContext) {
  const { selected, select, destination, forget, setComposerNode } =
    useChatNavigation();
  const service = useChatService();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [destinations, setDestinations] = useState<Record<string, Target>>({});
  const seenDestination = useRef(destination);
  const known = useRef(
    new Map<string, { nodeId: string; id: string; group: string }>(),
  );
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const nodes = useMemo(() => targets({ state, dispatch }), [state, dispatch]);
  const chat = useMemo(() => activeChat(list, selected), [list, selected]);
  // An offline owner's last published group is still authoritative for its
  // draft. Resolve it once per node, not for each chat in the snapshot.
  const groupOf = useMemo(() => groupScopes(state), [state]);
  const home = groupOf(state.local ?? nodes[0] ?? "");
  const target = destinations[home] ?? {};
  const nodeId = selected?.nodeId ?? target.nodeId ?? nodes[0] ?? "";
  // The new-chat picker can change owners before a chat ID exists.
  useLayoutEffect(() => setComposerNode?.(nodeId), [setComposerNode, nodeId]);
  const group = groupOf(nodeId);
  const projectId = selected ? chat?.item.projectId : target.projects?.[group];
  const setDestination = useCallback(
    ({ nodeId, projectId }: NonNullable<typeof destination>) => {
      // The selected computer can change groups even if the default owner
      // and the set of published scopes stay the same.
      const owner = nodeId ? groupOf(nodeId) : home;
      setDestinations((all) => {
        const previous = all[home];
        const projects =
          previous?.nodeId === nodeId ? previous?.projects : undefined;
        return {
          ...all,
          [home]: { nodeId, projects: { ...projects, [owner]: projectId } },
        };
      });
    },
    [home, groupOf],
  );
  const setTarget = useCallback(
    (nodeId: string) => {
      setDestinations((all) =>
        all[home]?.nodeId === nodeId ? all : { ...all, [home]: { nodeId } },
      );
    },
    [home],
  );
  useLayoutEffect(() => {
    // Only prune a previously witnessed chat on an authoritative live snapshot.
    // A create acknowledgement can arrive before the first matching snapshot.
    const retained = known.current;
    const current = new Set<string>();
    for (const row of list) {
      const item = {
        nodeId: row.nodeId,
        id: row.item.id,
        group: groupOf(row.nodeId),
      };
      const key = draftKey(item, item.group);
      current.add(key);
      retained.set(key, item);
    }
    const deleted: { nodeId: string; id: string }[] = [];
    const keys: string[] = [];
    for (const [key, item] of retained) {
      const node = state.nodes[item.nodeId];
      if (
        !current.has(key) &&
        item.group === groupOf(item.nodeId) &&
        node?.online &&
        Array.isArray(node.snapshot?.plugins.chats)
      ) {
        retained.delete(key);
        keys.push(key);
        deleted.push(item);
      }
    }
    if (!deleted.length) return;
    forget?.(deleted);
    setDrafts((previous) => {
      const next = { ...previous };
      for (const key of keys) delete next[key];
      return next;
    });
  }, [state, list, forget, groupOf]);
  const online = selected ? !!chat?.online : nodes.includes(nodeId);
  const key = draftKey(selected, group);
  const creating = !selected;
  const draft = drafts[key] ?? blankDraft;
  const [annotationsBlocked, setAnnotationsBlocked] = useState(false);
  const [recording, setRecording] = useState(false);
  const locked =
    draft.status === "sending" ||
    draft.status === "unknownCreate" ||
    draft.status === "unknownSend";
  useLayoutEffect(() => {
    if (seenDestination.current === destination) return;
    seenDestination.current = destination;
    if (!destination || locked || recording) return;
    setDestination(destination);
  }, [destination, locked, recording, setDestination]);
  // A group change starts a new session even when the owner and chat IDs
  // coincide. Invalidate pending multi-step sends before another RPC can run.
  const session = useMemo(() => ({ group, live: true }), [group]);
  useLayoutEffect(() => {
    session.live = true;
    return () => {
      session.live = false;
    };
  }, [session]);
  const destinationScope = useMemo(
    () => ({ session, nodeId, projectId, key }),
    [session, nodeId, projectId, key],
  );
  const [registered, setDelivery] = useState<{
    scope: typeof destinationScope;
    current: Delivery;
  }>();
  const delivery =
    registered?.scope === destinationScope ? registered.current : undefined;
  const bind = useCallback(
    (current: Delivery) => {
      setDelivery({ scope: destinationScope, current });
      return () =>
        setDelivery((previous) =>
          previous?.current === current ? undefined : previous,
        );
    },
    [destinationScope],
  );
  const active = useRef({ key, draft });
  useLayoutEffect(() => {
    active.current = { key, draft };
  }, [key, draft]);

  const update = useCallback(
    (value: Draft | ((previous: Draft) => Draft)) => {
      // Typing pins the chosen node. Losing a connection must never silently
      // redirect the first message of a new conversation to a different machine.
      if (creating && nodeId) setTarget(nodeId);
      setDrafts((all) => {
        const current = all[key] ?? blankDraft;
        const next = typeof value === "function" ? value(current) : value;
        return next === current ? all : { ...all, [key]: next };
      });
    },
    [key, nodeId, setTarget, creating],
  );

  const insert = useCallback(
    (spoken: string) => {
      const phrase = spoken.trim();
      if (!phrase || !session.live || active.current.key !== key) return;
      if (creating && nodeId) setTarget(nodeId);
      setDrafts((all) => {
        const current = all[key] ?? blankDraft;
        if (
          current.status !== "idle" &&
          current.status !== "failed" &&
          current.status !== "uploadFailed"
        )
          return all;
        const separator = !current.text || /\s$/.test(current.text) ? "" : " ";
        const text = current.text + separator + phrase;
        return { ...all, [key]: { ...current, text, status: "idle" } };
      });
    },
    [key, nodeId, setTarget, creating, session],
  );

  async function send() {
    if (registered && !delivery) return;
    if (recording || chat?.item.archived || selected?.subagent) return;
    if (!canSend(draft, online) || (delivery && delivery.mode !== "send"))
      return;
    const pending: Draft = { ...draft, status: "sending" };
    update(pending);
    let destination = key;
    const result = await submitDraft(
      dispatch,
      nodeId,
      selected,
      draft,
      (created) => {
        destination = draftKey(created, group);
        // A snapshot can list the new chat before create resolves. Keep any
        // edit already made there and settle the original in its own field.
        const chatKey = destination;
        setDrafts((all) =>
          all[key] !== pending || (all[chatKey] && all[chatKey] !== blankDraft)
            ? all
            : { ...all, [key]: blankDraft, [chatKey]: pending },
        );
        if (session.live && active.current.key === key) select(created);
      },
      delivery,
      projectId,
      session,
    );
    setDrafts((all) => {
      const owner = all[destination] === pending ? destination : key;
      return all[owner] === pending ? { ...all, [owner]: result } : all;
    });
  }

  const canSteer =
    !!selected &&
    !selected.subagent &&
    !recording &&
    !draft.files?.length &&
    !draft.skills &&
    delivery?.mode === "busy" &&
    canSend(draft, online);
  const steer = useMemo<ContextType<typeof SteerContext>>(() => {
    if (!canSteer) return;
    return (action) => {
      // The button only changes as the draft becomes eligible or ineligible.
      // Submit the latest committed edit for this chat, never a render in flight.
      const current = active.current;
      if (!session.live || current.key !== key) return;
      const pending: Draft = { ...current.draft, status: "sending" };
      update(pending);
      void steerDraft(dispatch, nodeId, current.draft, action).then(
        (result) => {
          setDrafts((all) =>
            all[key] === pending ? { ...all, [key]: result } : all,
          );
        },
      );
    };
  }, [canSteer, key, update, dispatch, nodeId, session]);
  const editable = !selected && !locked && !recording;
  const readOnly = locked || !!chat?.item.archived || !!selected?.subagent;
  const scope = useMemo<ContextType<typeof ComposerContext>>(
    () => ({
      session,
      nodeId,
      id: selected?.id,
      online,
      projectId,
      initialAgent: chat?.item.initialAgent,
      onProject: editable
        ? (id) => setDestination({ nodeId, projectId: id })
        : undefined,
      locked: readOnly,
      insert,
      voiceBusy: setRecording,
      bind,
    }),
    [
      session,
      nodeId,
      selected?.id,
      online,
      projectId,
      chat?.item.initialAgent,
      editable,
      readOnly,
      insert,
      bind,
      setDestination,
    ],
  );
  // On navigation the provider binds before paint. Until then use the
  // destination's own turn for presentation, never the previous chat's calls.
  const turn =
    !delivery && selected
      ? service?.turn(state, nodeId, selected.id)
      : undefined;
  const mode: Delivery["mode"] | undefined =
    delivery?.mode ?? (turn ? (activeTurn(turn) ? "busy" : "send") : undefined);
  const hasSelector = !!delivery?.selector || !!turn;
  const { provider, model, modelName } =
    delivery?.selector?.choice ?? turn?.choice ?? {};
  const surface = useMemo(
    () => ({
      chat,
      selected,
      delivery: mode && {
        mode,
        selector: hasSelector
          ? { choice: provider ? { provider, model, modelName } : null }
          : undefined,
      },
    }),
    [chat, selected, mode, hasSelector, provider, model, modelName],
  );

  return (
    <ComposerContext value={scope}>
      <PluginSlot name="runtime" />
      <SurfaceContext key={group} value={surface}>
        <DraftContext
          value={{
            chat,
            selected,
            nodes,
            recording,
            annotationsBlocked,
            setAnnotationsBlocked,
            draft,
            delivery,
            update,
            onTarget: selected ? undefined : setTarget,
            onSend: () => void send(),
          }}
        >
          <div
            data-chat-pane=""
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <PluginSlot name="renderer" />
            {!selected?.subagent && (
              <SteerContext value={steer}>
                <PluginSlot name="composer" />
              </SteerContext>
            )}
          </div>
        </DraftContext>
      </SurfaceContext>
    </ComposerContext>
  );
}

function ChatSettings({ state }: PluginContext) {
  const { t } = useTranslation("chats");
  if (
    state.catalog.get("chat-list")?.status !== "enabled" &&
    state.catalog.get("chat-title-generation")?.status !== "enabled"
  )
    return <p className="ui-empty">{t("settingsEmpty")}</p>;
  return (
    <>
      <PluginSlot name="settings" builtin="chat-list" />
      <PluginSlot name="settings" builtin="chat-title-generation" />
    </>
  );
}

export default {
  id: "chats",
  slot: "editor.content",
  Component: Editor,
  contributions: { "editor.toolbar": Toolbar, "workbench.tools": ChatActions },
  settings: [
    {
      id: "chats",
      order: 4,
      title: { ru: ru.settings, en: en.settings },
      icon: <MessagesSquare aria-hidden="true" />,
      Component: ChatSettings,
    },
  ],
} satisfies Plugin;
