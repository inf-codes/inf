import { expect, test } from "bun:test";
import type { AppState, Json } from "@inf.codes/plugin-sdk";
import {
  failure,
  header,
  inbox,
  limits,
  owner,
  plugin,
  review,
  stopPreview,
} from "./model";

const address = { nodeId: "studio", scope: "a".repeat(64), chatId: "origin" };
const origin = { id: address.chatId, title: "Coordinator" };
const worker = { id: "worker", title: "Worker" };
const proof = "f".repeat(64);
const taskId = "e".repeat(32);
const turn = "turn";

test("archive availability is per owner and does not invalidate task or policy state", () => {
  const { state, config } = fixture();
  const get = () => owner(state, address.nodeId, 1);
  const key = get()?.key;
  expect(get()?.autoArchive).toBeUndefined();
  for (const value of [false, true, false, "true", 1, null]) {
    Object.assign(config, { autoArchive: value });
    config.revision++;
    expect(get()?.autoArchive).toBe(
      typeof value === "boolean" ? value : undefined,
    );
    expect(get()?.limit).toBe(8);
    expect(get()?.supportsUnlimited).toBe(false);
    expect(get()?.key).toBe(key);
    expect(owner(state, "other")).toBeUndefined();
  }
});

function fixture() {
  const installation = {
    status: "enabled",
    revision: 1,
    writer: "studio",
    digest: null,
  };
  const config = { epoch: 4, limit: 8, revision: 2 };
  const data = {
    node: { id: address.nodeId },
    settings: { scope: address.scope },
    plugins: { [plugin]: installation },
    [plugin]: config,
    chats: [origin, worker],
  };
  const node = { online: true, snapshot: { plugins: data } };
  const catalog = new Map([[plugin, { status: "enabled" }]]);
  const state = {
    local: null,
    phoneId: "phone",
    catalog,
    nodes: {
      studio: node,
      other: {
        snapshot: { plugins: { chats: [{ ...origin, title: "Other" }] } },
      },
    },
  } as unknown as AppState;
  return { state, node, config, installation, data, catalog };
}

test("a control channel follows its owner, client, policy, installation and connection", () => {
  const { state, node, data, config, installation, catalog } = fixture();
  const get = () => owner(state, address.nodeId, 1);
  const key = get()?.key;
  expect(key).toBeString();
  expect(header(state, "studio", origin.id)).toEqual(origin);
  expect(header(state, "other", origin.id)?.title).toBe("Other");
  expect(header(state, "other", worker.id)).toBeUndefined();
  expect(owner(state, "studio", 2)?.key).not.toBe(key);
  expect(owner({ ...state, phoneId: "another" }, "studio", 1)?.key).not.toBe(
    key,
  );
  config.revision++;
  expect(get()?.key).toBe(key);
  config.epoch++;
  expect(get()?.key).not.toBe(key);
  config.epoch--;
  installation.revision++;
  expect(get()?.key).not.toBe(key);
  installation.revision--;
  node.online = false;
  expect(get()?.online).toBe(false);
  node.online = true;
  data.settings.scope = "b".repeat(64);
  expect(get()?.key).not.toBe(key);
  data.settings.scope = "invalid";
  expect(get()).toBeUndefined();
  data.settings.scope = address.scope;
  data.node.id = "other";
  expect(get()).toBeUndefined();
  data.node.id = address.nodeId;
  config.limit = 99;
  expect(get()).toBeUndefined();
  config.limit = 8;
  installation.status = "disabled";
  expect(get()).toBeUndefined();
  installation.status = "enabled";
  catalog.set(plugin, { status: "disabled" });
  expect(get()).toBeUndefined();
});

test("only an owner advertising support can offer Unlimited", () => {
  const { state, config } = fixture();
  const current = () => owner(state, address.nodeId);
  const legacy = current();
  expect(legacy?.limit).toBe(8);
  expect(legacy?.supportsUnlimited).toBe(false);
  expect(limits(false)).toEqual([0, 4, 8, 16]);
  Object.assign(config, { limit: "unlimited" });
  expect(current()).toBeUndefined();
  for (const supportsUnlimited of [false, null, 1, "true"]) {
    Object.assign(config, { supportsUnlimited });
    expect(current()).toBeUndefined();
  }
  Object.assign(config, {
    supportsUnlimited: true,
    limit: 8,
    autoArchive: true,
  });
  expect(current()?.key).not.toBe(legacy?.key);
  expect(limits(true)).toEqual([0, 4, 8, 16, "unlimited"]);
  for (const limit of limits(true)) {
    Object.assign(config, { limit });
    expect(current()?.limit).toBe(limit);
    expect(current()?.autoArchive).toBe(true);
  }
  for (const limit of ["0", "16", "Unlimited", null, undefined, -1, 17]) {
    Object.assign(config, { limit });
    expect(current()).toBeUndefined();
  }
});

const plan = {
  ...worker,
  action: "start" as const,
  newTitle: null,
  agent: { provider: "codex", model: "test" },
  project: { id: "project", name: "Atlas" },
  message: "Inspect the form",
  worktree: {
    create: true,
    source: "/demo/atlas",
    path: "/demo/atlas-inf-ui",
    branch: "inf/ui",
    base: "b".repeat(40),
  },
  proof,
  expiresAt: 100,
  uncertain: false,
  declined: false,
};
const card = { ...address, turnId: turn, links: [worker], proposals: [plan] };
const delivery = {
  messageId: "d".repeat(64),
  taskId,
  targetId: worker.id,
  title: worker.title,
  status: "admitted" as const,
  text: "Check the form",
  provider: "codex",
  model: "test",
  used: 1,
  limit: 8,
  incoming: false,
  stopped: false,
};
const listing = {
  ...address,
  kind: "tasks",
  items: [delivery],
  activeCount: 1,
  nextOffset: null,
};
const stop = { ...listing, stop: { proof, targets: [origin, worker] } };

test("an unlimited history page keeps the real count, deadline and stop proof", () => {
  const row = {
    ...delivery,
    used: 123,
    limit: "unlimited" as const,
    expiresAt: 1234567890000,
  };
  const page = { ...stop, items: [row] };
  expect(inbox(page, address).items).toEqual([row]);
  expect(stopPreview(page, address, taskId).proof).toBe(proof);
  for (const patch of [
    { used: 0 },
    { used: 1.5 },
    { used: Number.MAX_SAFE_INTEGER + 1 },
    { limit: 16 },
    { limit: null },
    { limit: "Unlimited" },
    { expiresAt: null },
    { expiresAt: 0 },
    { expiresAt: Number.MAX_SAFE_INTEGER },
  ]) {
    expect(() =>
      inbox({ ...page, items: [{ ...row, ...patch }] }, address),
    ).toThrow();
  }
});

test("fallback lookups show reusable addresses, keeping repeated deliveries distinct", () => {
  const second = {
    ...delivery,
    messageId: "a".repeat(64),
    status: "completed",
  };
  const tasks = { ...listing, items: [delivery, second] };
  const read = (result: Json) =>
    review({ ...card, result }, address, turn).result;
  const rows = read(tasks);
  expect(rows?.map((row) => row.id)).toEqual([taskId, taskId]);
  expect(rows?.map((row) => row.key)).toEqual([
    delivery.messageId,
    second.messageId,
  ]);
  expect(rows?.map((row) => row.status)).toEqual(["admitted", "completed"]);
  expect(JSON.stringify(rows)).not.toContain(delivery.text);
  expect(() => read({ ...tasks, nodeId: "other" })).toThrow();
  expect(() =>
    read({ ...tasks, items: [{ ...delivery, taskId: null }] }),
  ).toThrow();
  expect(
    read({ nodeId: address.nodeId, kind: "chats", items: [worker] })?.[0]?.id,
  ).toBe(worker.id);
});

test("decisions reject another group, node, chat, turn or task and incomplete targets", () => {
  expect(review(card, address, turn).proposals[0]).toEqual(plan);
  expect(inbox(listing, address).active).toBe(1);
  expect(stopPreview(stop, address, taskId).proof).toBe(proof);
  for (const changed of [
    { nodeId: "other" },
    { scope: "b".repeat(64) },
    { chatId: "other" },
  ]) {
    expect(() => review({ ...card, ...changed }, address, turn)).toThrow();
    expect(() => inbox({ ...listing, ...changed }, address)).toThrow();
    expect(() =>
      stopPreview({ ...stop, ...changed }, address, taskId),
    ).toThrow();
  }
  expect(() => review(card, address, "other")).toThrow();
  expect(() => stopPreview(stop, address, "another")).toThrow();
  for (const targets of [
    [],
    [origin],
    [worker],
    [{ ...origin, title: "" }, worker],
  ]) {
    expect(() =>
      stopPreview({ ...stop, stop: { proof, targets } }, address, taskId),
    ).toThrow();
  }
  const bad: Json[] = [
    { proof: "forged" },
    { declined: true },
    { uncertain: true },
    { message: null },
    { agent: null },
    { project: null },
    { worktree: { ...plan.worktree, base: "unknown" } },
    { action: "delete" },
    { newTitle: "wrong" },
    { expiresAt: -1 },
  ];
  for (const change of bad) {
    const row = Object.assign({}, plan, change);
    expect(() =>
      review({ ...card, proposals: [row] }, address, turn),
    ).toThrow();
  }
  for (const change of [
    { status: "unknown" },
    { taskId: "other" },
    { limit: 0 },
    { used: 9 },
    { messageId: "invalid" },
    { text: null },
    { incoming: 0 },
  ]) {
    expect(() =>
      inbox({ ...listing, items: [{ ...delivery, ...change }] }, address),
    ).toThrow();
  }
  expect(() => inbox({ ...listing, activeCount: -1 }, address)).toThrow();
  expect(failure(Error("outcome_unknown"))).toBe("unknown");
  expect(failure("outcome_unknown")).toBe("unknown");
  expect(failure("forbidden")).toBe("failed");
});
