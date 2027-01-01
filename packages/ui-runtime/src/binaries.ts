import type { Client } from "./client";

export type BinaryPackage =
  | { version: string; target: string; supported: false }
  | {
      version: string;
      target: string;
      supported: true;
      bytes: number;
      sha256: string;
      host: string;
      managed: boolean;
      cached: boolean;
    };

export type BinaryBinding = {
  plugin: string;
  version: string;
  binary: string;
  bindingRevision: number;
  configured: boolean;
  path: string | null;
  suggested: string | null;
  operations: Record<
    string,
    {
      args: string[];
      mode: "stdio" | "run";
      cwd: "private" | "workspace";
      timeoutMs: number | null;
      turnArgs?: boolean;
      desktopSession?: boolean;
      secretEnv: Record<string, { set: string; key: string }>;
    }
  >;
  install?: BinaryPackage;
};

export type PrivacyPane = "accessibility" | "screenRecording";

/** Opens a named macOS System Settings pane. The user decides whether to grant access. */
export const openPrivacyPane = (local: Client["local"], pane: PrivacyPane) =>
  local<null>("privacy.open", { pane });

export type BindingReceipt = {
  bindingRevision: number;
  path: string;
  sha256: string;
  configured: true;
};

// These are owner controls for a trusted local view, never plugin worker
// callbacks or peer requests. Send back the revision the person reviewed.
export function nativeBinaries(local: Client["local"]) {
  const identity = (row: BinaryBinding) => ({
    plugin: row.plugin,
    binary: row.binary,
    expectedRevision: row.bindingRevision,
  });
  return {
    list: (plugin: string) =>
      local<BinaryBinding[]>("binaries.list", { plugin }),
    pick: () => local<string | null>("binaries.pick", {}),
    bind: (row: BinaryBinding, path: string) =>
      local<BindingReceipt>("binaries.bind", { ...identity(row), path }),
    install: (row: BinaryBinding) => {
      if (!row.install?.supported)
        return Promise.reject(new Error("Unsupported platform"));
      return local<BindingReceipt>("binaries.install", {
        ...identity(row),
        sha256: row.install.sha256,
      });
    },
    unbind: (row: BinaryBinding) =>
      local<null>("binaries.unbind", identity(row)),
  };
}
