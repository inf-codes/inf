import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { onAction, removeActive } from "@tauri-apps/plugin-notification";
import { type Channel, type Notice, pluginId } from "./model";

export function channel(): Channel {
  if ("mobileApp" in document.documentElement.dataset) return "mobile";
  return isTauri() ? "desktop" : "web";
}

export interface Device {
  permission: NotificationPermission | "unsupported";
  enabled: boolean;
  localOnly?: boolean;
  canUpgrade?: boolean;
}

export async function device(
  dispatch: Dispatch,
  nodeId: string,
  operation: "status" | "enable" | "disable" | "settings",
): Promise<Device> {
  if (channel() === "mobile") {
    const result = await dispatch(nodeId, {
      plugin: pluginId,
      action: "device",
      payload: { operation },
    });
    if (
      isObject(result) &&
      typeof result.enabled === "boolean" &&
      (result.permission === "denied" ||
        result.permission === "default" ||
        result.permission === "granted")
    ) {
      return {
        permission: result.permission,
        enabled: result.enabled,
        localOnly: result.localOnly === true,
        canUpgrade: result.canUpgrade === true,
      };
    }
    throw Error("unavailable");
  }
  if (channel() === "desktop") {
    const enabled =
      operation === "enable"
        ? (await invoke("plugin:notification|request_permission")) === "granted"
        : await invoke<boolean | null>(
            "plugin:notification|is_permission_granted",
          );
    return {
      enabled: !!enabled,
      permission: enabled == null ? "default" : enabled ? "granted" : "denied",
    };
  }
  if (!window.isSecureContext || typeof window.Notification !== "function")
    return { enabled: false, permission: "unsupported" };
  const permission =
    operation === "enable"
      ? await Notification.requestPermission()
      : Notification.permission;
  return { permission, enabled: permission === "granted" };
}

type Close = () => void;
const actions = new Map<number, () => void>();

export function listenDesktop() {
  const listener = onAction(({ actionId, notification }) => {
    if (notification && actionId === "tap") actions.get(notification.id)?.();
  }).catch(() => undefined);
  return () => {
    void listener.then((handle) => handle?.unregister()).catch(() => undefined);
  };
}

export async function present(
  dispatch: Dispatch,
  nodeId: string,
  notice: Notice,
  body: string,
  open: () => void,
  current: () => boolean,
): Promise<Close | undefined> {
  const target = channel();
  if (target === "mobile") {
    // The shell can check the local receipt without a round trip to the host.
    // Remote phones get exactly one banner, from Expo.
    if (notice.kind === "test" || !current()) return;
    const displayed = await dispatch(nodeId, {
      plugin: pluginId,
      action: "device",
      payload: { operation: "present", id: notice.id },
    });
    if (displayed !== true) return;
    return () => {
      void dispatch(nodeId, {
        plugin: pluginId,
        action: "device",
        payload: { operation: "dismiss", id: notice.id },
      }).catch(() => undefined);
    };
  }
  const status = await device(dispatch, nodeId, "status");
  if (!current() || !status.enabled || status.permission !== "granted") return;
  const title = notice.title ?? "inf.codes";
  if (target === "desktop") {
    const id = crypto.getRandomValues(new Int32Array(1))[0] & 0x7fffffff;
    actions.set(id, open);
    try {
      await invoke("plugin:notification|notify", {
        options: { id, title, body },
      });
    } catch (reason) {
      actions.delete(id);
      throw reason;
    }
    return () => {
      actions.delete(id);
      void removeActive([{ id }]).catch(() => undefined);
    };
  }
  const banner = new Notification(title, {
    body,
    tag: `${nodeId}/${notice.id}`,
  });
  banner.onclick = open;
  return () => {
    banner.onclick = null;
    banner.close();
  };
}
