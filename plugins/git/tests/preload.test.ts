import { expect, test } from "bun:test";
import { Client } from "@inf.codes/ui-runtime";
import { sessions } from "../session";
import { getReview, selection, state, workspace } from "./fixture";

function setup() {
  const calls: string[] = [];
  const data = { branch: "main", fail: false };
  const client = new Client(async (_, { method, params }) => {
    calls.push(String(method));
    if (method === "status")
      return { branch: data.branch, files: [{ path: "a.ts", status: " M" }] };
    if (method === "history") return { branches: [data.branch], commits: [] };
    if (method === "diff") {
      if (data.fail) throw Error("Unavailable");
      const { path } = params as { path: string };
      return { path, diff: "+content", revision: String(calls.length) };
    }
    throw Error("Unexpected RPC");
  });
  return { calls, client, data };
}

test("mount, hover and opening Changes share one status and history without fetching diffs", async () => {
  const { client, calls, data } = setup();
  const review = getReview(client);
  const header = review.subscribe(() => {});
  review.prepare();
  const panel = review.subscribe(() => {});
  review.prepare();
  await Bun.sleep(0);
  review.prepare();
  await Bun.sleep(0);
  expect(calls).toEqual(["status", "history"]);
  expect(review.snapshot().status?.branch).toBe("main");
  expect(review.snapshot().history?.branches).toEqual(["main"]);
  data.branch = "new";
  review.prepare(true);
  await Bun.sleep(0);
  expect(calls).toEqual(["status", "history", "status", "history"]);
  expect(review.snapshot().history?.branches).toEqual(["new"]);
  data.branch = "topic";
  await review.refresh();
  await Bun.sleep(0);
  expect(review.snapshot().history?.branches).toEqual(["topic"]);
  panel();
  header();
});

test("only the same network, node, project, checkout and plugin binding share metadata between chats", async () => {
  const { client, calls } = setup();
  const get = sessions();
  const mount = (node = state, selected = selection) => {
    const review = get(node, selected, client);
    if (!review) throw Error("Missing Git review");
    const stop = review.subscribe(() => {});
    review.prepare();
    return { review, stop };
  };
  const first = mount();
  await Bun.sleep(0);
  const patch = await first.review.patch({}, "a.ts");
  expect(first.review.peek({}, "a.ts")).toEqual(patch);
  first.stop();
  expect(first.review.peek({}, "a.ts")).toBeUndefined();
  const other = mount(state, {
    ...selection,
    chat: undefined,
    draft: { id: "two" },
  });
  expect(other.review.snapshot().status?.branch).toBe("main");
  expect(other.review.snapshot().history?.branches).toEqual(["main"]);
  expect(other.review.peek({}, "a.ts")).toBeUndefined();
  other.stop();
  expect(calls).toEqual(["status", "history", "diff"]);
  for (const { review, stop } of [
    mount({ ...state, identity: { ...state.identity, networkId: "two" } }),
    mount({ ...state, identity: { ...state.identity, nodeId: "two" } }),
    mount(state, {
      ...selection,
      workspace: { ...workspace, projectId: "two" },
    }),
    mount(state, { ...selection, workspace: { ...workspace, id: "two" } }),
    mount(state, { ...selection, workspace: { ...workspace, path: "/other" } }),
    mount({
      ...state,
      plugins: state.plugins.map((plugin) => ({
        ...plugin,
        bindingRevision: 2,
      })),
    }),
  ]) {
    expect(review.snapshot().status).toBeUndefined();
    expect(review.snapshot().history).toBeUndefined();
    stop();
  }
  expect(calls.filter((method) => method === "history")).toHaveLength(7);
  expect(calls.filter((method) => method === "status")).toHaveLength(7);
});

test("file intent shares the pending and ready patch, isolates comparisons and retries failures", async () => {
  const { client, calls, data } = setup();
  const review = getReview(client);
  const stop = review.subscribe(() => {});
  review.preload({}, "a.ts");
  const read = review.patch({}, "a.ts");
  expect(read).toBe(review.patch({}, "a.ts"));
  const patch = await read;
  expect(await review.patch({}, "a.ts")).toBe(patch);
  expect(calls).toEqual(["diff"]);
  expect(review.peek({ base: "main" }, "a.ts")).toBeUndefined();
  await review.patch({ base: "main" }, "a.ts");
  expect(review.peek({}, "a.ts")).toBeUndefined();
  await review.patch({}, "b.ts");
  expect(calls).toHaveLength(3);
  await review.refresh();
  expect(review.peek({}, "b.ts")).toBeUndefined();
  data.fail = true;
  review.preload({}, "b.ts");
  await Bun.sleep(0);
  data.fail = false;
  expect((await review.patch({}, "b.ts")).path).toBe("b.ts");
  expect(calls).toEqual(["diff", "diff", "diff", "status", "diff", "diff"]);
  stop();
});

test("a late prefetch cannot overwrite the next file or populate a refreshed preview", async () => {
  const pending: ((result: unknown) => void)[] = [];
  const client = new Client(async (_, { method }) =>
    method === "status"
      ? { branch: "main", files: [] }
      : new Promise((resolve) => pending.push(resolve)),
  );
  const review = getReview(client);
  const stop = review.subscribe(() => {});
  const first = review.patch({}, "a.ts");
  const next = review.patch({}, "b.ts");
  pending[1]({ path: "b.ts", revision: "2" });
  pending[0]({ path: "a.ts", revision: "1" });
  await Promise.all([first, next]);
  expect(review.peek({}, "b.ts")?.revision).toBe("2");
  const late = review.patch({}, "a.ts");
  await review.refresh();
  pending[2]({ path: "a.ts", revision: "3" });
  await late;
  expect(review.peek({}, "a.ts")).toBeUndefined();
  stop();
});

test("disabled plugins, unavailable workspaces and unmounted views never issue speculative reads", async () => {
  const { calls, client } = setup();
  const get = sessions();
  expect(
    get(
      {
        ...state,
        plugins: state.plugins.map((item) => ({ ...item, enabled: false })),
      },
      selection,
      client,
    ),
  ).toBeUndefined();
  expect(
    get(state, { ...selection, workspace: undefined }, client),
  ).toBeUndefined();
  const review = get(
    {
      ...state,
      plugins: state.plugins.filter((item) => item.id !== "inf.files"),
    },
    selection,
    client,
  );
  if (!review) throw Error("Missing Git review");
  review.prepare();
  const stop = review.subscribe(() => {});
  review.preload({}, "a.ts");
  await expect(review.patch({}, "a.ts")).rejects.toThrow(
    "Enable Workspace files",
  );
  await expect(review.check({}, "a.ts")).rejects.toThrow("unavailable");
  stop();
  review.preload({ base: "main" }, "a.ts");
  review.prepare(true);
  expect(calls).toEqual([]);
});
