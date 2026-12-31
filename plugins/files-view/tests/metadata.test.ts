import { expect, test } from "bun:test";
import { Client, type Snapshot } from "../../../packages/ui-runtime/src/client";
import { fileMetadata } from "../metadata";

function enabled(...args: Parameters<typeof fileMetadata>) {
  const files = fileMetadata(...args);
  if (!files) throw Error("Expected file plugin to be available");
  return files;
}

function fixture() {
  const calls: unknown[] = [];
  const client = new Client(async (_, params) => {
    calls.push(params);
    return params.method === "list"
      ? [{ name: "src", path: "src", kind: "directory" }]
      : { branch: "main" };
  });
  const state: Snapshot = {
    identity: { networkId: "net", nodeId: "one", deviceId: "local" },
    workspaces: ["a", "b"].map((id) => ({
      id,
      path: id,
      projectId: "project",
    })),
    plugins: [
      { id: "inf.files", version: "1", enabled: true, permissions: [] },
    ],
    cursor: 0,
    projects: [],
    chats: [],
    turns: [],
    messages: [],
  };
  return {
    calls,
    core: {
      metadata: client.metadata,
      query: client.query,
      state,
      error: null,
    },
  };
}

test("intent and first open share pending directory and branch reads, revisits refresh in place", async () => {
  const { calls, core } = fixture();
  const warm = enabled(core, "a");
  const first = enabled(core, "a");
  const list = warm.list.load();
  const branch = warm.branch.load();
  expect(first.list.load()).toBe(list);
  expect(first.branch.load()).toBe(branch);
  await Promise.all([list, branch]);
  expect(first.list.peek()?.[0].name).toBe("src");
  expect(first.branch.peek()?.branch).toBe("main");
  await first.list.load();
  await first.branch.load();
  expect(calls).toHaveLength(2);
  const directory = enabled(core, "a", "src");
  expect(directory.list.peek()).toBeUndefined();
  expect(directory.branch.peek()?.branch).toBe("main");
  await directory.list.load();
  expect(calls.at(-1)).toEqual({
    plugin: "inf.files",
    method: "list",
    params: { workspaceId: "a", path: "src" },
  });
  const refresh = first.list.load(true);
  expect(first.list.peek()).toBe(await list);
  await refresh;
  expect(calls).toHaveLength(4);
});

test("file metadata is confined to the current workspace, server binding and node", async () => {
  const { core } = fixture();
  await enabled(core, "a").list.load();
  expect(enabled(core, "b").list.peek()).toBeUndefined();
  core.state.identity.nodeId = "two";
  expect(enabled(core, "a").list.peek()).toBeUndefined();
  core.state.identity.nodeId = "one";
  core.state.plugins[0].bindingRevision = 1;
  expect(enabled(core, "a").list.peek()).toBeUndefined();
  expect(fileMetadata(core, "missing")).toBeUndefined();
  expect(fileMetadata({ ...core, error: "Offline" }, "a")).toBeUndefined();
  core.state.plugins[0].enabled = false;
  expect(fileMetadata(core, "a")).toBeUndefined();
});
