import {
  bodies,
  type Channel,
  message,
  type Notice,
  pluginId,
  type Target,
} from "./model.ts";

export type Local = <T>(
  method: string,
  params: Record<string, unknown>,
) => Promise<T>;
type Permission = NotificationPermission | "unavailable";
export type Access = {
  permission: Permission;
  token?: string;
  native: boolean;
};

export function platform(): Channel {
  if (typeof window === "undefined") return "web";
  if ("ReactNativeWebView" in window) return "mobile";
  return "__TAURI__" in window || "__TAURI_INTERNALS__" in window
    ? "desktop"
    : "web";
}

export async function permission(
  local: Local,
  channel: Channel,
  request = false,
): Promise<Access> {
  if (channel !== "web") {
    try {
      const data = await local<Access>(
        request ? "notifications.request" : "notifications.status",
        {},
      );
      if (
        data &&
        ["granted", "denied", "default", "unavailable"].includes(
          data.permission,
        ) &&
        (channel === "mobile" || data.permission !== "unavailable")
      ) {
        return {
          permission: data.permission,
          token: channel === "mobile" ? data.token : undefined,
          native: true,
        };
      }
    } catch {
      // Older desktop shells may provide the browser Notification API.
    }
    if (channel === "mobile")
      return { permission: "unavailable", native: false };
  }
  if (typeof Notification === "undefined" || !window.isSecureContext)
    return { permission: "unavailable", native: false };
  return {
    permission: request
      ? await Notification.requestPermission()
      : Notification.permission,
    native: false,
  };
}

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private storage may be disabled. Keep in-memory claims for this session.
  }
}
export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function clientSession(): Session {
  const name = `${pluginId}:device`;
  const device = load(name) || randomId();
  save(name, device);
  const channel = platform();
  return { device, channel, client: randomId() };
}
export type Session = {
  device: string;
  channel: Channel;
  client: string;
  wake?: (refresh?: boolean) => void;
};

function peerKey(network: string, node: string) {
  return `${pluginId}:route:${network}:${node}`;
}
export function remember(network: string, node: string, peer: string | null) {
  save(peerKey(network, node), peer ?? "");
}
export function destination(
  network: string,
  node: string,
): string | null | undefined {
  const previous = load(peerKey(network, node));
  return previous === null ? undefined : previous || null;
}

export function validTarget(input: unknown): input is Target {
  if (!input || typeof input !== "object") return false;
  const { id, nodeId, chatId } = input as Target;
  return (
    typeof id === "string" &&
    /^[a-f0-9]{32}$/.test(id) &&
    typeof nodeId === "string" &&
    /^[\w.-]{1,128}$/.test(nodeId) &&
    typeof chatId === "string" &&
    /^[\w.-]{0,128}$/.test(chatId)
  );
}

// Changing computers temporarily unmounts unified plugins. The destination
// may even load a different signed version. Hand off only the opaque IDs
// within this window and consume the tap once, on the intended node.
const tapKey = `${pluginId}:tap`;
export function handoff(peer: string | null, target: Target) {
  try {
    sessionStorage.setItem(
      tapKey,
      JSON.stringify({
        peer,
        target: { id: target.id, nodeId: target.nodeId, chatId: target.chatId },
        expires: Date.now() + 30_000,
      }),
    );
  } catch {
    // The mounted instance can still handle taps without session storage.
  }
}
export function takeHandoff(
  peer: string | null,
  node: string,
): Target | undefined {
  try {
    const raw = sessionStorage.getItem(tapKey);
    if (!raw) return;
    sessionStorage.removeItem(tapKey);
    const tap = JSON.parse(raw);
    if (
      tap?.peer === peer &&
      tap.expires > Date.now() &&
      validTarget(tap.target) &&
      tap.target.nodeId === node
    )
      return tap.target;
  } catch {
    // Ignore unavailable storage or invalid data.
  }
}

// A single origin can have multiple windows. Hold one lock through the OS
// call and persist only opaque notice IDs, including across reloads.
export function claims(scope: string) {
  const key = `${pluginId}:seen:${scope}`;
  const seen = new Set<string>();
  return async (id: string, show: () => Promise<boolean>) => {
    const run = async () => {
      if (seen.has(id)) return false;
      const previous = load(key)?.split(",").slice(-255) ?? [];
      if (previous.includes(id)) return false;
      if (!(await show())) return false;
      if (seen.size >= 256) seen.clear();
      seen.add(id);
      save(key, [...previous, id].join(","));
      return true;
    };
    return navigator.locks ? navigator.locks.request(key, run) : run();
  };
}

export function delivery(
  channel: Channel,
  nodeId: string,
  local: Local,
  open: (target: Target) => void,
) {
  const active = new Map<string, Notification>();
  const once = claims(`${channel}:${nodeId}`);
  let disposed = false;
  async function display(
    row: Notice,
    access: Access,
    focused: () => string | undefined,
  ) {
    if (
      channel === "mobile" ||
      !Object.hasOwn(bodies, row.kind) ||
      row.nodeId !== nodeId ||
      access.permission !== "granted" ||
      !validTarget(row)
    )
      return false;
    return once(row.id, async () => {
      if (disposed || (row.chatId && focused() === row.chatId)) return false;
      const payload = message(row);
      if (access.native) {
        await local("notifications.show", payload);
      } else {
        const key = row.chatId || row.id;
        const notification = new Notification(payload.title, {
          body: payload.body,
          tag: `${pluginId}:${nodeId}:${key}`,
        });
        active.get(key)?.close();
        active.set(key, notification);
        notification.onclose = () => {
          if (active.get(key) === notification) active.delete(key);
        };
        notification.onclick = () => {
          if (disposed || active.get(key) !== notification) return;
          window.focus();
          open(row);
          notification.close();
        };
      }
      return true;
    });
  }
  return {
    display,
    async dismiss(chatId: string, access: Access) {
      active.get(chatId)?.close();
      active.delete(chatId);
      if (access.native)
        await local("notifications.dismiss", { nodeId, chatId });
    },
    dispose() {
      disposed = true;
      for (const notification of active.values()) notification.close();
      active.clear();
    },
  };
}
