import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  navigateTo,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { groupScopes, publishedScope } from "../groups";
import { useChatNavigation, useChatVisible } from "../workbench/context";
import {
  canOpen,
  Inbox,
  notices,
  pluginId,
  type Settings,
  settings,
} from "./model";
import { type Destination, listenMobile } from "./open";
import { channel, device, listenDesktop, present } from "./platform";

interface SourceProps {
  nodeId: string;
  value: Json;
  dispatch: Dispatch;
  config: Settings;
  focused: boolean;
  open: (destination: Destination) => void;
}

function Source({
  nodeId,
  value,
  dispatch,
  config,
  focused,
  open,
}: SourceProps) {
  const { t } = useTranslation(pluginId);
  const { selected } = useChatNavigation();
  const chatVisible = useChatVisible();
  const local = channel();
  const enabled = config[`${local}Enabled`];
  const inbox = useRef(new Inbox());
  const banners = useRef(new Map<string, () => void>());
  const touched = useRef(0);

  const active = useEffectEvent(
    () =>
      focused &&
      document.visibilityState === "visible" &&
      (local === "mobile" || document.hasFocus()),
  );

  const touch = useEffectEvent(async () => {
    const at = Date.now();
    if (
      !active() ||
      !enabled ||
      !config.activeDeviceFirst ||
      at - touched.current < 30_000
    )
      return;
    touched.current = at;
    const owner = inbox.current;
    try {
      const current = await device(dispatch, nodeId, "status");
      if (
        owner === inbox.current &&
        current.enabled &&
        current.permission === "granted" &&
        active()
      ) {
        await dispatch(nodeId, {
          plugin: pluginId,
          action: "touch",
          payload: { channel: local },
        });
      }
    } catch {
      // Presence is advisory. Never block reading a chat on reporting it.
    }
  });

  const reconcile = useEffectEvent(() => {
    const visible =
      chatVisible &&
      selected?.nodeId === nodeId &&
      !selected.subagent &&
      active()
        ? selected.id
        : null;
    const tracker = inbox.current;
    const { read, show, close } = tracker.update(
      notices(value),
      local,
      visible,
    );
    for (const id of close) {
      banners.current.get(id)?.();
      banners.current.delete(id);
    }
    for (const id of read) {
      void dispatch(nodeId, {
        plugin: pluginId,
        action: "read",
        payload: { id },
      }).catch(() => undefined);
    }
    if (!enabled) return;
    for (const notice of show) {
      const { id, chatId } = notice;
      const current = () => inbox.current === tracker && tracker.current(id);
      const click = () => {
        if (current()) open({ nodeId, chatId });
      };
      const body = notice.body ?? t(`event.${notice.kind}`);
      void present(dispatch, nodeId, notice, body, click, current)
        .then((hide) => {
          if (!hide) return;
          if (!current()) return hide();
          banners.current.set(id, hide);
          if (config.activeDeviceFirst) {
            void dispatch(nodeId, {
              plugin: pluginId,
              action: "ack",
              payload: { id },
            }).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
  });

  useEffect(() => {
    const update = () => {
      reconcile();
      void touch();
    };
    const interact = () => void touch();
    window.addEventListener("focus", update);
    window.addEventListener("pointerdown", interact, true);
    window.addEventListener("wheel", interact, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", interact, true);
    document.addEventListener("visibilitychange", update);
    const live = banners.current;
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("pointerdown", interact, true);
      window.removeEventListener("wheel", interact, true);
      window.removeEventListener("keydown", interact, true);
      document.removeEventListener("visibilitychange", update);
      inbox.current = new Inbox();
      for (const hide of live.values()) hide();
      live.clear();
    };
  }, []);
  useEffect(() => {
    reconcile();
  });
  useEffect(() => {
    if (enabled && focused && config.activeDeviceFirst) void touch();
  }, [enabled, focused, config.activeDeviceFirst]);
  return null;
}

export function Delivery({ state, dispatch }: PluginContext) {
  const { select, showPanel } = useChatNavigation();
  const groupOf = useMemo(() => groupScopes(state), [state]);
  const pending = useRef<(Destination & { group?: string }) | undefined>(
    undefined,
  );
  const consume = useRef<{
    group(node: string): string | undefined;
    reveal(): void;
  } | null>(null);
  // A destination is never drawn. Coalesce taps in the same delivery task
  // and resolve them against the last committed view without another render.
  const open = useCallback((next: Destination) => {
    pending.current = { ...next, group: consume.current?.group(next.nodeId) };
    queueMicrotask(() => consume.current?.reveal());
  }, []);
  const sources = state.plugins.get(pluginId);
  const local = channel();
  const windowState = state.local
    ? state.nodes[state.local]?.snapshot?.plugins.window
    : null;
  const focused = !isObject(windowState) || windowState.focused !== false;
  const listening = !!sources?.some((source) => source.online);

  useEffect(() => {
    if (local === "mobile") return listenMobile(open);
    if (local === "desktop" && listening) return listenDesktop();
  }, [local, listening, open]);

  useLayoutEffect(() => {
    // A cold-start tap may precede the first snapshot. Once its owner or a
    // peer identifies the group, never replay the tap in another group.
    const group = (id: string) =>
      state.nodes[id]?.snapshot ||
      Object.values(state.nodes).some((node) =>
        publishedScope(node.snapshot?.plugins.settings),
      )
        ? groupOf(id)
        : undefined;
    const reveal = () => {
      const destination = pending.current;
      if (!destination) return;
      const { nodeId, chatId } = destination;
      const current = group(nodeId);
      if (destination.group === undefined) destination.group = current;
      else if (current !== undefined && current !== destination.group) {
        pending.current = undefined;
        return;
      }
      const node = state.nodes[nodeId];
      if (!node?.online || !node.snapshot) return;
      pending.current = undefined;
      if (
        (chatId !== null && !canOpen(node.snapshot.plugins.chats, chatId)) ||
        !settings(node.snapshot.plugins[pluginId])
      )
        return;
      if (local === "desktop" && state.local) {
        void dispatch(state.local, { plugin: "window", action: "focus" }).catch(
          () => undefined,
        );
      } else if (local === "web") {
        window.focus();
      }
      if (chatId === null) return;
      navigateTo("/");
      showPanel?.();
      select({ nodeId, id: chatId });
    };
    consume.current = { group, reveal };
    // An offline owner's tap remains pending until its snapshot returns.
    reveal();
    return () => {
      consume.current = null;
    };
  }, [state, dispatch, select, showPanel, local, groupOf]);

  return (
    sources?.map(({ nodeId, value, online }) => {
      const config = settings(value);
      return online && config ? (
        <Source
          key={JSON.stringify([groupOf(nodeId), nodeId])}
          nodeId={nodeId}
          value={value}
          config={config}
          dispatch={dispatch}
          focused={focused}
          open={open}
        />
      ) : null;
    }) ?? null
  );
}
