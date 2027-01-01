import { expect, test } from "bun:test";
import type { Snapshot } from "@inf.codes/ui-runtime";
import { MetadataCache } from "../../packages/ui-runtime/src/metadata";
import { catalogScopes } from "./catalog";
import { codex } from "./models";

type Plugin = Snapshot["plugins"][number];
const metadata = new MetadataCache();
function provider(id: string): Plugin {
  return {
    id,
    provider: { id, name: id },
    permissions: [],
    version: "1",
    configured: true,
    enabled: true,
  };
}
function snapshot(plugins: Plugin[]): Snapshot {
  return {
    plugins,
    identity: { networkId: "network", nodeId: "mac", deviceId: "desktop" },
    projects: [],
    workspaces: [],
    chats: [],
    turns: [],
    messages: [],
    cursor: 1,
  };
}

test("preload only configured catalog providers, including from an empty chat", () => {
  const allowed = [
    codex,
    "inf.provider-antigravity",
    "inf.provider-acp",
    "inf.provider-freehand",
    "inf.dots",
  ];
  const state = snapshot([
    ...allowed.map(provider),
    provider("other"),
    provider("inf.provider-claude"),
    { ...provider(codex), id: "other.plugin" },
  ]);
  const { warm, keys } = catalogScopes({ metadata, state });
  expect(warm).toEqual(keys);
  expect(warm.map(([id]) => id)).toEqual(allowed);
  expect(warm[0][1]).toBe(
    metadata.key(state.identity, provider(codex), "check"),
  );
  expect(warm[2][1]).toBe(
    metadata.key(state.identity, provider(allowed[2]), "catalog"),
  );
});

test("disconnection invalidates a catalog, legacy providers wait for an explicit lookup", () => {
  const disconnected = { ...provider(codex), configured: false };
  const state = snapshot([
    disconnected,
    { ...provider("inf.provider-antigravity"), enabled: false },
    { ...provider("inf.provider-acp"), configured: undefined },
  ]);
  const { warm, keys, clear } = catalogScopes({ metadata, state });
  expect(warm).toEqual([]);
  expect(keys.map(([id]) => id)).toEqual(["inf.provider-acp"]);
  expect(clear).toEqual([metadata.key(state.identity, disconnected, "check")]);
});

test("ordinary snapshots reuse catalog keys, account, plugin and computer changes do not", () => {
  const plugin = provider(codex);
  const state = snapshot([plugin]);
  const scoped = (next: Partial<Snapshot>) =>
    catalogScopes({ metadata, state: { ...state, ...next } });
  const current = scoped({});
  expect(scoped({ cursor: 2, plugins: [{ ...plugin }] })).toEqual(current);
  for (const change of [{ networkId: "other" }, { nodeId: "other" }]) {
    expect(scoped({ identity: { ...state.identity, ...change } })).not.toEqual(
      current,
    );
  }
  for (const change of [{ version: "2" }, { bindingRevision: 1 }]) {
    expect(scoped({ plugins: [{ ...plugin, ...change }] })).not.toEqual(
      current,
    );
  }
});
