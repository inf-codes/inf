import type { Dispatch, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import type {
  BarPlacement,
  BrowserOffer,
  PageMessage,
  ShellMessage,
} from "./index";
import type { AndroidCommand, AndroidUpdate } from "./updates";

const listeners = new Set<() => void>();
let update: AndroidUpdate | null = null;
let sendUpdate: ((command: AndroidCommand) => void) | undefined;

type Site = { url: string; offer: BrowserOffer } | { grant: string };
type Start = (target: string, site: Site, signal: AbortSignal) => Promise<Json>;
const browsers = new WeakMap<Dispatch, Start>();
const used = new WeakSet<Event>();

// Keep this out of plugin dispatch. Only the main, bundled workspace owns
// the channel and a trusted activation of a visible control may use it once.
export function openLocalSite(
  dispatch: Dispatch,
  event: Event,
  ...args: Parameters<Start>
) {
  const start = browsers.get(dispatch);
  if (
    !start ||
    window.top !== window ||
    !event.isTrusted ||
    event.eventPhase === Event.NONE ||
    !(event.target instanceof Node) ||
    !event.target.isConnected ||
    used.has(event) ||
    !(
      (event instanceof MouseEvent &&
        event.type === "click" &&
        event.button === 0) ||
      (event instanceof KeyboardEvent &&
        event.type === "keydown" &&
        event.key === "Enter" &&
        !event.repeat &&
        !event.isComposing)
    )
  )
    return Promise.reject("forbidden");
  used.add(event);
  return start(...args);
}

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

  const request = (
    message: (id: number) => PageMessage,
    signal?: AbortSignal,
  ) =>
    new Promise<Json>((resolve, reject) => {
      if (pending.size >= 32) {
        reject("busy");
        return;
      }
      const id = ++nextId;
      function stop(reason: string) {
        clearTimeout(timeout);
        pending.delete(id);
        signal?.removeEventListener("abort", cancel);
        reject(reason);
        if (signal) {
          try {
            post({ type: "cancelLocalSite", id });
          } catch {
            // The native session may already have stopped.
          }
        }
      }
      const cancel = () => stop("offline");
      // The desktop may have acted. Never replay a command automatically.
      const timeout = setTimeout(() => stop("outcome_unknown"), 35000);
      pending.set(id, ({ result }) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        if ("Ok" in result) resolve(result.Ok);
        else reject(result.Err);
      });
      try {
        if (signal?.aborted) throw Error("offline");
        signal?.addEventListener("abort", cancel, { once: true });
        post(message(id));
      } catch {
        signal?.removeEventListener("abort", cancel);
        clearTimeout(timeout);
        pending.delete(id);
        reject("offline");
      }
    });

  const dispatch: Dispatch = (target, action) =>
    request((id) => ({ type: "dispatch", id, target, action }));
  browsers.set(dispatch, (target, site, signal) =>
    request(
      (id) =>
        "grant" in site
          ? {
              type: "dispatch",
              id,
              target,
              action: {
                plugin: "browser",
                action: "preview",
                payload: site.grant,
              },
            }
          : {
              type: "openLocalSite",
              id,
              target,
              url: site.url,
              offer: site.offer,
            },
      signal,
    ),
  );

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
