import { type Selection, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  type Access,
  delivery,
  destination,
  handoff,
  permission,
  remember,
  type Session,
  takeHandoff,
  validTarget,
} from "./client";
import { pluginId, type Status, type Sync, type Target } from "./model";

export function useNode() {
  const { state, error } = useCore();
  return !error &&
    state?.plugins.some(
      (item) => item.id === pluginId && item.enabled !== false,
    )
    ? state.identity.nodeId
    : undefined;
}

export function Overlay({
  session,
  selection,
}: {
  session: Session;
  selection: Selection;
}) {
  const node = useNode();
  const { state, selected, query, local, selectNode } = useCore();
  const network = state?.identity.networkId;
  const screens = useArea("workbench.pages/v1");
  const chatId =
    screens.activeId ||
    selection.chat?.archived ||
    (selection.rightPanel?.compact && selection.rightPanel.active)
      ? undefined
      : selection.chat?.id;
  const current = useRef({ chatId, selection, screens });
  const pending = useRef<Target | null>(null);
  const changes = state?.chats
    .map((chat) => [chat.id, chat.updatedAt, chat.archived].join(":"))
    .join("|");

  useLayoutEffect(() => {
    current.current = { chatId, selection, screens };
  });
  useEffect(() => {
    if (!node || network === undefined) return;
    remember(network, node, selected);
    const { channel, client, device } = session;
    let stopped = false;
    let active = document.hasFocus() && !document.hidden;
    let since = 0;
    let timer: number | undefined;
    let refreshing = true;
    let queued = false;
    let busy = false;
    let access: Access = { permission: "unavailable", native: false };
    const focused = () =>
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      !document.querySelector('[role="dialog"]')
        ? current.current.chatId
        : undefined;
    const call = <T,>(method: string, params: Record<string, unknown>) =>
      query<T>("plugin.call", { plugin: pluginId, method, params });
    function open(target: Target) {
      if (stopped || !node || network === undefined || !validTarget(target))
        return;
      if (target.nodeId !== node) {
        const peer = destination(network, target.nodeId);
        if (peer === undefined || peer === selected) return;
        pending.current = target;
        handoff(peer, target);
        void selectNode(peer).catch(() => {
          takeHandoff(peer, target.nodeId);
          pending.current = null;
        });
        return;
      }
      pending.current = null;
      if (target.chatId) {
        current.current.screens.clear();
        current.current.selection.rightPanel?.show();
        current.current.selection.openChat(target.chatId);
      }
      void call("read", { id: target.id }).catch(() => {});
    }
    const clientDelivery = delivery(channel, node, local, open);
    const onActivity = () => {
      if (!document.hidden && document.hasFocus()) active = true;
    };
    function wake(refresh = false) {
      refreshing ||= refresh;
      if (stopped) return;
      if (busy) {
        queued = true;
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, 0);
    }
    function onFocus() {
      onActivity();
      wake(true);
    }
    function onBlur() {
      wake();
    }
    async function poll() {
      if (stopped) return;
      busy = true;
      let delay = 5_000;
      try {
        // A cold-start tap must work even when refreshing an Expo token fails.
        if (channel !== "web" && !document.hidden) {
          const click = await local<Target | null>(
            "notifications.take",
            {},
          ).catch(() => null);
          if (stopped) return;
          if (click) open(click);
          if (pending.current) return;
        }
        if (refreshing) {
          refreshing = false;
          access = await permission(local, channel);
          if (stopped) return;
          if (
            channel === "mobile" &&
            access.permission === "granted" &&
            access.token
          ) {
            // A phone can switch between computers. Only forward an Expo
            // token to a computer the user has registered it with.
            const status = await call<Status>("status", { device });
            if (stopped) return;
            if (
              status.settings.mobileEnabled &&
              status.devices.some((d) => d.current)
            ) {
              const result = await call<{ registered: boolean }>("register", {
                device,
                nodeId: node,
                token: access.token,
                renew: true,
              });
              if (!result.registered) access.token = undefined;
            } else access.token = undefined;
          }
        }
        if (stopped || pending.current) return;
        const allowed =
          access.permission === "granted" &&
          (channel !== "mobile" || !!access.token);
        const request = {
          channel,
          client,
          allowed,
          active,
          focus: focused() ?? null,
          since,
        };
        active = false;
        const data = await call<Sync>("sync", request);
        if (stopped) return;
        delay = data.next;
        for (const id of data.dismissed) {
          if (stopped) return;
          // Some desktop platforms can show alerts but cannot remove them.
          await clientDelivery.dismiss(id, access).catch(() => undefined);
        }
        since = data.now;
        for (const row of data.notices) {
          if (stopped) return;
          const shown = await clientDelivery.display(row, access, focused);
          if (shown && !stopped) await call("received", { id: row.id });
        }
      } catch {
        // Reconnect on the next pass. Do not copy native errors or tokens to logs.
        refreshing = true;
      } finally {
        busy = false;
        if (!stopped) {
          timer = window.setTimeout(poll, queued ? 0 : delay);
          queued = false;
        }
      }
    }
    const tap = takeHandoff(selected, node) ?? pending.current;
    if (tap?.nodeId === node) open(tap);
    else pending.current = null;
    session.wake = wake;
    const actions = ["keydown", "pointerdown", "wheel", "touchstart"];
    for (const action of actions)
      window.addEventListener(action, onActivity, {
        capture: true,
        passive: true,
      });
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onFocus);
    wake();
    return () => {
      stopped = true;
      session.wake = undefined;
      window.clearTimeout(timer);
      for (const action of actions)
        window.removeEventListener(action, onActivity, true);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onFocus);
      clientDelivery.dispose();
    };
  }, [node, network, selected, query, local, selectNode, session]);
  useEffect(() => session.wake?.(), [session, changes, chatId]);
  return null;
}
