import { type AndroidUpdater, updateCommand } from "./updates";

interface Native {
  call(request: string): Promise<string>;
  installedVersion?(): {
    platform: "ios" | "android";
    current: string;
    build: string;
  };
}
type Peer = { deviceId: string; role: string; online: boolean };
type Result = { deviceId: string };
type Params = Record<string, unknown>;
type Envelope = { error?: { message: string; code: string }; result?: unknown };

export type Connection =
  | { phase: "opening" | "storage" | "joining" }
  | { phase: "idle"; error?: "invalid" | "unavailable" | "refused" }
  | {
      phase: "pending" | "cancelling";
      fingerprint: string;
      cancelFailed?: boolean;
    }
  | { phase: "connected"; deviceId: string };

// Only check the two wire formats here. The native transport verifies the
// signature, expiry, intended role and membership before saving a profile.
export function invitation(text: string): string | undefined {
  const token = text.trim();
  if (token.length > 8192) return;
  if (
    /^inf-pair-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(token) ||
    /^[A-Za-z0-9_-]+\.[a-fA-F0-9]{128}$/.test(token)
  )
    return token;
}

function code(error: unknown) {
  return typeof error === "object" && error && "code" in error
    ? error.code
    : "";
}

// Native pairing and the embedded workbench must share one session. Never
// publish the invitation, raw native errors, profile path, or network keys.
export function createClient(
  transport: Native,
  updates?: AndroidUpdater,
  notifications?: (method: string, params: Params) => Promise<unknown>,
) {
  async function rpc<T>(method: string, params: Params = {}): Promise<T> {
    const reply: Envelope = JSON.parse(
      await transport.call(JSON.stringify({ method, params })),
    );
    if (reply.error) throw reply.error;
    return reply.result as T;
  }

  let state: Connection = { phase: "opening" };
  let previous: Extract<Connection, { phase: "connected" }> | undefined;
  let session = 0;
  const snapshot = () => state;
  const listeners = new Set<() => void>();
  function publish(next: Connection) {
    state = next;
    for (const listener of listeners) listener();
  }
  function connected(info: Result) {
    session++;
    previous = undefined;
    publish({ phase: "connected", deviceId: info.deviceId });
  }

  function back() {
    if (state.phase !== "idle" || !previous) return;
    const saved = previous;
    previous = undefined;
    publish(saved);
  }
  async function restore() {
    try {
      connected(await rpc<Result>("open"));
    } catch (reason) {
      publish(
        code(reason) === "not_paired"
          ? { phase: "idle" }
          : { phase: "storage" },
      );
    }
  }
  let ready = restore();
  function open() {
    if (state.phase === "storage") {
      publish({ phase: "opening" });
      ready = restore();
    }
    return ready;
  }

  let finishing: Promise<void> | undefined;
  async function join(input: string) {
    await ready;
    const token = invitation(input);
    if (!token || state.phase !== "idle")
      throw Error("Invalid invitation or already connected");
    publish({ phase: "joining" });
    let info: { fingerprint: string };
    try {
      info = await rpc(previous ? "pair.replace" : "pair.begin", { token });
    } catch (reason) {
      publish({
        phase: "idle",
        error: code(reason) === "peer_offline" ? "unavailable" : "invalid",
      });
      throw Error("Could not start pairing. Use a new invitation.");
    }
    finishing = rpc<Result>("pair.finish")
      .then(connected, () => {
        if (state.phase !== "cancelling")
          publish({ phase: "idle", error: "refused" });
      })
      .finally(() => {
        finishing = undefined;
      });
    publish({ phase: "pending", fingerprint: info.fingerprint });
    return { fingerprint: info.fingerprint };
  }

  async function cancel() {
    if (state.phase !== "pending") return;
    const current = state;
    publish({ phase: "cancelling", fingerprint: current.fingerprint });
    try {
      await rpc("pair.cancel");
      // Wait until the previous native finish has settled before accepting a
      // new QR. If approval won the race the persisted profile takes priority.
      await finishing;
      if (snapshot().phase === "cancelling") publish({ phase: "idle" });
    } catch {
      if (snapshot().phase === "cancelling")
        publish(
          finishing
            ? { ...current, cancelFailed: true }
            : { phase: "idle", error: "refused" },
        );
    }
  }

  async function dispatch(method: string, params: Params, source?: number) {
    await ready;
    if (source !== undefined && source !== session)
      throw Error("Workspace changed");
    switch (method) {
      case "notifications.request":
      case "notifications.status":
      case "notifications.take":
      case "notifications.dismiss":
        if (state.phase !== "connected" || !notifications)
          throw Error("Notifications unavailable");
        return notifications(method, params);
      case "updates.info":
        if (Object.keys(params).length) throw Error("Invalid update request");
        return (
          updates?.snapshot() ??
          (transport.installedVersion
            ? { ...transport.installedVersion(), enabled: false }
            : null)
        );
      case "updates.action":
        if (state.phase !== "connected" || !updates?.snapshot())
          throw Error("Updates unavailable");
        // Downloads can outlive a WebView request. Send the initial transition
        // now and deliver subsequent changes through the local update event.
        void updates.command(updateCommand(params));
        return updates.snapshot();
      case "network.list":
        return {
          deviceId: state.phase === "connected" ? state.deviceId : "",
          mobile: true,
          canReconnect: state.phase === "connected",
          owner: false,
          configured: state.phase === "connected",
          networkId: "",
          nodeId: "",
          pairingError:
            state.phase === "storage"
              ? "Could not open device"
              : state.phase === "idle" && state.error
                ? "Pairing failed. Use a new invitation."
                : undefined,
          peers: state.phase === "connected" ? await rpc<Peer[]>("peers") : [],
        };
      case "network.reconnect":
        // The WebView can only open the native pairing screen. A replacement
        // invitation must be supplied and confirmed there by the user.
        if (state.phase !== "connected") throw Error("Already pairing");
        previous = state;
        publish({ phase: "idle" });
        return null;
      case "network.join":
        if (previous || typeof params.token !== "string")
          throw Error("Invalid invitation");
        return join(params.token);
      case "network.call": {
        if (
          state.phase !== "connected" ||
          typeof params.peer !== "string" ||
          typeof params.method !== "string"
        )
          throw Error("Select a connected node");
        const response = await rpc<Envelope>("request", {
          peer: params.peer,
          payload: { method: params.method, params: params.params },
        });
        if (response.error) throw response.error;
        return response.result;
      }
      default:
        throw Error("Choose a computer in Devices");
    }
  }

  async function send(message: string, source?: number) {
    const { id, method, params } = JSON.parse(message);
    if (!Number.isSafeInteger(id) || !params || typeof params !== "object")
      throw Error("Invalid request");
    try {
      return { id, result: await dispatch(method, params, source) };
    } catch (reason) {
      return {
        id,
        error: (reason as Error)?.message ?? "Device request failed",
      };
    }
  }
  return {
    open,
    back,
    session: () => session,
    reconnecting: () => !!previous,
    join,
    cancel,
    send,
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function bridge(transport: Native) {
  return createClient(transport).send;
}
