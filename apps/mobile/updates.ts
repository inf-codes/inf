import type { AppUpdate } from "../../packages/ui-runtime/src/app-updates";

// The page can request an operation on a version the phone already found.
// URLs, files, package names, Android intents and network policy stay native.
export type AndroidCommand =
  | { operation: "check" }
  | { operation: "automatic"; enabled: boolean }
  | { operation: "download" | "install" | "settings"; version: string };

export function updateCommand(input: Record<string, unknown>): AndroidCommand {
  const { operation, version, enabled } = input;
  const keys = Object.keys(input).length;
  if (operation === "check" && keys === 1) return { operation };
  if (operation === "automatic" && keys === 2 && typeof enabled === "boolean")
    return { operation, enabled };
  if (
    (operation === "download" ||
      operation === "install" ||
      operation === "settings") &&
    keys === 2 &&
    typeof version === "string" &&
    /^\d{1,4}\.\d{1,3}\.\d{1,3}$/.test(version)
  )
    return { operation, version };
  throw Error("Invalid update command");
}

export type AndroidUpdate = AppUpdate & {
  platform: "android";
  enabled: true;
};

export const updateInterval = 6 * 60 * 60 * 1000;

type Info = Pick<AndroidUpdate, "current" | "ready" | "automatic">;
type Result =
  | { status: "current" | "checkFailed" | "downloadFailed" | "signatureFailed" }
  | { status: "ready"; version: string }
  | { status: "available"; version: string; size: number };

export interface UpdateDriver {
  info(): Promise<Info | null>;
  automatic(enabled: boolean): void;
  check(automatic: boolean, requested: string): Promise<Result>;
  install(
    version: string,
    settings: boolean,
  ): Promise<"permission" | "settings" | "installer" | "invalid">;
}

// One instance for the lifetime of the app, independent of the paired computer
// and WebView. Only a user action for a verified version can start an intent.
export class AndroidUpdater {
  private state: AndroidUpdate | null = null;
  private listeners = new Set<() => void>();
  private lastCheck = -Infinity;
  private active = false;
  private checking = false;

  constructor(
    private readonly driver: UpdateDriver | null,
    private readonly now: () => number = Date.now,
  ) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(state: AndroidUpdate) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  async initialize() {
    if (!this.driver) return false;
    if (this.state) return true;
    const info = await this.driver.info();
    if (!info) return false;
    if (!this.state) {
      this.publish({
        ...info,
        platform: "android",
        enabled: true,
        status: info.ready ? "ready" : "idle",
      });
      if (info.ready) this.lastCheck = this.now();
    }
    return true;
  }

  async foreground(active: boolean) {
    this.active = active;
    if (active && this.now() - this.lastCheck >= updateInterval)
      await this.check(true);
  }

  async unmetered() {
    const status = this.state?.status;
    if (
      status === "available" ||
      status === "checkFailed" ||
      status === "downloadFailed"
    ) {
      if (!this.active) this.lastCheck = -Infinity;
      else await this.check(true);
    }
  }

  progress(percent: number) {
    if (!this.checking || !this.state) return;
    this.publish({
      ...this.state,
      status:
        percent < 0
          ? "downloading"
          : percent === 100
            ? "verifying"
            : "progress",
      percent,
    });
  }

  private async check(automatic: boolean, requested = "") {
    if (
      !this.active ||
      !this.driver ||
      !this.state ||
      this.checking ||
      this.state.status === "installing" ||
      this.state.status === "permission" ||
      (automatic && !this.state.automatic)
    )
      return;
    this.checking = true;
    this.lastCheck = this.now();
    const previous = this.state.ready;
    this.publish({
      ...this.state,
      available: undefined,
      size: undefined,
      ready: null,
      status: "checking",
    });
    try {
      const result = await this.driver.check(automatic, requested);
      const state = { ...this.state, percent: undefined };
      if (result.status === "ready")
        this.publish({ ...state, ready: result.version, status: "ready" });
      else if (result.status === "available")
        this.publish({
          ...state,
          available: result.version,
          size: result.size,
          status: "available",
        });
      else if (previous && result.status === "checkFailed")
        this.publish({ ...state, ready: previous, status: "ready" });
      else this.publish({ ...state, status: result.status });
    } catch {
      this.publish({
        ...this.state,
        ready: previous,
        status: previous ? "ready" : "checkFailed",
      });
    } finally {
      this.checking = false;
    }
  }

  async command(command: AndroidCommand) {
    if (!this.state || !this.driver || !this.active) return;
    if (command.operation === "automatic") {
      try {
        this.driver.automatic(command.enabled);
      } catch {
        // Keep the displayed switch at the last persisted value.
        return;
      }
      this.publish({ ...this.state, automatic: command.enabled });
      if (command.enabled && !this.state.ready) await this.check(true);
      return;
    }
    if (this.checking || this.state.status === "installing") return;
    if (command.operation === "check") return this.check(false);
    if (command.operation === "download") {
      if (this.state.available === command.version)
        await this.check(false, command.version);
      return;
    }
    const settings = command.operation === "settings";
    if (
      this.state.ready !== command.version ||
      settings !== (this.state.status === "permission")
    )
      return;
    this.publish({ ...this.state, status: "installing" });
    try {
      const result = await this.driver.install(command.version, settings);
      if (result === "invalid") {
        this.publish({ ...this.state, ready: null, status: "signatureFailed" });
      } else {
        // Returning from Settings or cancelling the installer never retries it.
        this.publish({
          ...this.state,
          status: result === "permission" ? "permission" : "ready",
        });
      }
    } catch {
      this.publish({ ...this.state, status: "installFailed" });
    }
  }
}
