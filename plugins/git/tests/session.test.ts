import { expect, test } from "bun:test";
import {
  Client,
  Registry,
  type Selection,
  type Snapshot,
} from "@inf.codes/ui-runtime";
import manifest from "../plugin.json";
import { id, sessionKey, sessions } from "../session";
import setup from "../ui";

test("the public view registers exactly the declared header, panel and composer slots", () => {
  const registry = new Registry("inf.workbench");
  const dispose = registry.register(id, setup);
  for (const slot of manifest.requires.slots) {
    expect(registry.get(slot).map((item) => item.id)).toEqual([id]);
  }
  registry.setEnabled(id, false);
  for (const slot of manifest.requires.slots)
    expect(registry.get(slot)).toHaveLength(0);
  dispose();
});

test("the composer callback follows the live draft and is never reused across chats, worktrees, nodes or clients", () => {
  const state = { identity: { networkId: "one", nodeId: "host" } } as Snapshot;
  const selection = {
    workspace: { id: "work" },
    chat: { id: "chat" },
  } as Selection;
  const key = sessionKey(state, selection);
  const get = sessions();
  const client = new Client(async () => {
    throw Error("No RPC should send a message");
  });
  const a = get(key, "work", client.query);
  const messages: string[] = [];
  const unbind = a.bind(() => false);
  expect(a.add("busy")).toBe(false);
  const current = a.bind((text) => {
    messages.push(text);
    return true;
  });
  unbind();
  expect(a.add("")).toBe(false);
  expect(get(key, "work", client.query).add("draft")).toBe(true);
  for (const other of [
    sessionKey(
      { ...state, identity: { ...state.identity, networkId: "other" } },
      selection,
    ),
    sessionKey(
      { ...state, identity: { ...state.identity, nodeId: "other" } },
      selection,
    ),
    sessionKey(state, { ...selection, chat: undefined, draft: { id: "new" } }),
    sessionKey(state, { ...selection, workspace: undefined }),
  ]) {
    expect(get(other, "work", client.query).add("crossed")).toBe(false);
  }
  const different = new Client(async () => null);
  expect(get(key, "work", different.query).add("crossed")).toBe(false);
  current();
  expect(a.add("archived")).toBe(false);
  expect(messages).toEqual(["draft"]);
});

test("overlapping refreshes combine into one follow-up and a late response cannot replace a new session", async () => {
  const pending: ((result: unknown) => void)[] = [];
  const client = new Client(async (method, params) => {
    expect(method).toBe("plugin.call");
    expect(params).toEqual({
      plugin: id,
      method: "status",
      params: { workspaceId: "work" },
    });
    return new Promise((resolve) => pending.push(resolve));
  });
  const review = sessions()("chat", "work", client.query);
  const stop = review.subscribe(() => {});
  const first = review.refresh();
  await Promise.all([review.refresh(), review.refresh()]);
  expect(pending).toHaveLength(1);
  pending[0]({ branch: "main", files: [] });
  await first;
  expect(pending).toHaveLength(2);
  stop();
  expect(review.snapshot().status).toBeUndefined();
  const leave = review.subscribe(() => {});
  const latest = review.refresh();
  pending[2]({ branch: "latest", files: [] });
  await latest;
  pending[1]({ branch: "old", files: [] });
  await Bun.sleep(0);
  expect(review.snapshot().status?.branch).toBe("latest");
  expect(review.snapshot().refreshing).toBe(false);
  leave();
});

test("an RPC failure clears stale working tree data and a new read recovers", async () => {
  let error = false;
  const client = new Client(async () => {
    if (error) throw Error("Unavailable");
    return { branch: null, files: [] };
  });
  const review = sessions()("chat", "work", client.query);
  const stop = review.subscribe(() => {});
  await review.refresh();
  expect(review.snapshot().status?.branch).toBeNull();
  error = true;
  await review.refresh();
  expect(review.snapshot().status).toBeUndefined();
  expect(review.snapshot().error).toBe("Unavailable");
  error = false;
  await review.refresh();
  expect(review.snapshot().error).toBeUndefined();
  stop();
});
