export type AppUpdate = {
  platform: "desktop" | "ios" | "android";
  current: string;
  build?: string;
} & (
  | { enabled: false }
  | {
      enabled?: true;
      automatic: boolean;
      ready: string | null;
      available?: string;
      percent?: number;
      size?: number;
      status:
        | "idle"
        | "checking"
        | "current"
        | "available"
        | "downloading"
        | "progress"
        | "verifying"
        | "ready"
        | "installing"
        | "permission"
        | "checkFailed"
        | "downloadFailed"
        | "signatureFailed"
        | "installFailed";
    }
);

export type AppUpdateAction =
  | { operation: "check" }
  | { operation: "automatic"; enabled: boolean }
  | {
      operation: "download" | "install" | "settings";
      version: string;
      locale?: "ru" | "en";
    };

export type DesktopBridge = {
  invoke(command: string, args?: object): Promise<unknown>;
  Channel?: new (receive: (percent: number | null) => void) => unknown;
};
type Info = { current: string; ready: string | null; enabled: boolean };
type Active = Exclude<AppUpdate, { enabled: false }>;
const preference = "inf.codes.automatic-updates";

// The local shell owns the timer and the pending installer. Changing plugins
// or selecting a remote node must not start another check or change its target.
export function desktopUpdates(bridge: DesktopBridge | undefined) {
  let state: AppUpdate | null = null;
  let stopped = false;
  let busy = false;
  function publish(next: AppUpdate) {
    if (stopped) return;
    state = next;
    window.dispatchEvent(new Event("inf:updates"));
  }
  function update(patch: Partial<Active>) {
    if (state && state.enabled !== false) publish({ ...state, ...patch });
  }
  async function check() {
    if (
      !bridge?.Channel ||
      !state ||
      state.enabled === false ||
      state.ready ||
      busy ||
      stopped
    )
      return;
    busy = true;
    update({ status: "checking", percent: undefined });
    let active = true;
    try {
      const onProgress = new bridge.Channel((percent) => {
        if (active)
          update({
            status:
              percent === null
                ? "downloading"
                : percent === 100
                  ? "verifying"
                  : "progress",
            percent: percent ?? undefined,
          });
      });
      const ready = (await bridge.invoke("check_desktop_update", {
        onProgress,
      })) as string | null;
      update({
        ready,
        status: ready ? "ready" : "current",
        percent: undefined,
      });
    } catch (reason) {
      update({
        status:
          reason === "signature"
            ? "signatureFailed"
            : reason === "download"
              ? "downloadFailed"
              : "checkFailed",
        percent: undefined,
      });
    } finally {
      active = false;
      busy = false;
    }
  }
  function poll() {
    if (state && state.enabled !== false && state.automatic) void check();
  }
  function retry() {
    if (
      state &&
      state.enabled !== false &&
      (state.status === "checkFailed" || state.status === "downloadFailed")
    )
      poll();
  }
  let timer: number | undefined;
  async function initialize() {
    if (!bridge?.Channel || window.top !== window) return;
    const info = (await bridge.invoke("desktop_update_info")) as Info | null;
    if (!info?.current || stopped) return;
    if (!info.enabled) {
      publish({ platform: "desktop", current: info.current, enabled: false });
      return;
    }
    let automatic = true;
    try {
      automatic = localStorage.getItem(preference) !== "false";
    } catch {
      // Storage is optional for this session.
    }
    publish({
      ...info,
      platform: "desktop",
      automatic,
      status: info.ready ? "ready" : "idle",
    });
    timer = window.setInterval(poll, 6 * 60 * 60 * 1000);
    window.addEventListener("online", retry);
    poll();
  }
  const startup = initialize().catch(() => undefined);
  return {
    stop() {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", retry);
    },
    async read(action?: Record<string, unknown>) {
      await startup;
      if (!action || !state || state.enabled === false || !bridge || stopped)
        return state;
      if (
        action.operation === "automatic" &&
        typeof action.enabled === "boolean"
      ) {
        try {
          localStorage.setItem(preference, String(action.enabled));
        } catch {
          // Still respect the choice until the window closes.
        }
        update({ automatic: action.enabled });
        poll();
      } else if (action.operation === "check") {
        void check();
      } else if (
        action.operation === "install" &&
        state.ready &&
        !busy &&
        action.version === state.ready
      ) {
        busy = true;
        const version = state.ready;
        update({ status: "installing" });
        void bridge
          .invoke("install_desktop_update", {
            version,
            locale: action.locale === "ru" ? "ru" : "en",
          })
          .then(
            () => update({ status: "ready" }),
            () => update({ status: "installFailed" }),
          )
          .finally(() => {
            busy = false;
          });
      }
      return state;
    },
  };
}
