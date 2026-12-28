import type { Dispatch, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import type { BarPlacement, PageMessage, ShellMessage } from "./index";
import type { AndroidCommand, AndroidUpdate } from "./updates";

const listeners = new Set<() => void>();
let update: AndroidUpdate | null = null;
let sendUpdate: ((command: AndroidCommand) => void) | undefined;

export const androidUpdates = {
  snapshot: () => update,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  send(command: AndroidCommand) {
    sendUpdate?.(command);
  },
};

export function pageBridge(
  post: (message: PageMessage) => void,
  placeBar: (placement: BarPlacement) => void,
  openNotification?: (destination: { nodeId: string; chatId: string }) => void,
) {
  let nextId = 0;
  let subscribed: ((view: NetworkView) => void) | undefined;
  const pending = new Map<
    number,
    (message: Extract<ShellMessage, { type: "response" }>) => void
  >();

  const dispatch: Dispatch = (target, action) =>
    new Promise<Json>((resolve, reject) => {
      if (pending.size >= 32) {
        reject("busy");
        return;
      }
      const id = ++nextId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        // The desktop may have acted. Never replay a command automatically.
        reject("outcome_unknown");
      }, 35000);
      pending.set(id, ({ result }) => {
        clearTimeout(timeout);
        if ("Ok" in result) resolve(result.Ok);
        else reject(result.Err);
      });
      try {
        post({ type: "dispatch", id, target, action });
      } catch {
        clearTimeout(timeout);
        pending.delete(id);
        reject("offline");
      }
    });

  return {
    dispatch,
    subscribe(listener: (view: NetworkView) => void) {
      subscribed = listener;
      post({ type: "ready" });
    },
    receive(message: ShellMessage) {
      if (message.type === "update") {
        update = message.state;
        sendUpdate = (command) => post({ type: "update", command });
        for (const listener of listeners) listener();
        return;
      }
      if (message.type === "notification") {
        openNotification?.({ nodeId: message.nodeId, chatId: message.chatId });
        return;
      }
      if (message.type === "bar") {
        placeBar(message.placement);
        return;
      }
      if (message.type === "view") {
        subscribed?.(message.view);
        return;
      }
      const resolve = pending.get(message.id);
      if (!resolve) return;
      pending.delete(message.id);
      resolve(message);
    },
  };
}
