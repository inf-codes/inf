import { expect, test } from "bun:test";
import {
  active,
  type Diagram,
  deliveryLabel,
  type Edge,
  exchange,
  graphChats,
  graphData,
  initialComputer,
  type Message,
  overview,
  refreshCursor,
} from "./graph-model";
import type { Owner } from "./model";

const target: Owner = {
  key: "session",
  nodeId: "studio",
  scope: "a".repeat(64),
  installation: [3, "studio"],
  epoch: 2,
  revision: 1,
  online: true,
  limit: 8,
  supportsUnlimited: true,
  supportsGraph: true,
};
const chain = {
  taskId: "a".repeat(32),
  owner: "coordinator",
  began: 123,
  active: true,
  closed: false,
  occurrence: 1,
};
const worker = "recipient";
const edge: Edge = { worker, tasks: 2, sent: "admitted", reply: "completed" };
const selected: Diagram = {
  chain,
  focus: worker,
  edges: [edge],
  received: "completed",
  page: 0,
  pages: 1,
};
const data = { kind: "overview", items: [chain], selected, more: false };

test("a reply must belong to this node, group, policy and installation", () => {
  const header = {
    nodeId: target.nodeId,
    scope: target.scope,
    installation: target.installation,
    epoch: target.epoch,
  };
  expect(overview(graphData({ ...header, data }, target)).selected).toEqual(
    selected,
  );
  for (const changed of [
    { nodeId: "lab" },
    { scope: "b".repeat(64) },
    { installation: [3, "other"] },
    { installation: [4, "studio"] },
    { epoch: 1 },
  ]) {
    expect(() => graphData({ ...header, ...changed, data }, target)).toThrow();
  }
});

test("overview requires bounded pages of real, distinct assignments", () => {
  for (const invalid of [
    { items: [chain, chain] },
    { items: [{ ...chain, closed: true }] },
    { items: [{ ...chain, taskId: "unscoped" }] },
    { items: [{ ...chain, began: -1 }] },
    { selected: null },
    { selected: { ...selected, page: 1 } },
    { selected: { ...selected, edges: [edge, edge] } },
    { selected: { ...selected, edges: [{ ...edge, worker: chain.owner }] } },
    { selected: { ...selected, edges: [{ ...edge, sent: "done" }] } },
    {
      selected: {
        ...selected,
        edges: Array.from({ length: 9 }, (_, i) => ({
          ...edge,
          worker: String(i),
        })),
      },
    },
  ]) {
    expect(() => overview({ ...data, ...invalid })).toThrow();
  }
  expect(active("admitted")).toBe(true);
  expect(active("pending")).toBe(true);
  expect(active("completed")).toBe(false);
  expect(deliveryLabel("completed")).toBe("graph.ready");
  expect(deliveryLabel("completed", true)).toBe("graph.received");
  expect(deliveryLabel(null, true)).toBe("graph.noReplies");
});

test("history validates direction, journal position and worker independently of message text", () => {
  const first: Message = {
    seq: 10,
    taskId: chain.taskId,
    from: chain.owner,
    to: worker,
    text: "Final report?",
    assignment: true,
    status: "completed",
  };
  const reply = {
    ...first,
    seq: 12,
    from: worker,
    to: chain.owner,
    text: "Assignment complete",
    assignment: false,
  };
  const page = {
    kind: "messages",
    taskId: chain.taskId,
    worker,
    items: [first, reply],
    older: false,
    newer: false,
  };
  expect(exchange(page, chain, worker).items).toEqual(page.items);
  const report: Message = { ...reply, text: "Details", final: true };
  expect(exchange({ ...page, items: [report] }, chain, worker).items).toEqual([
    report,
  ]);
  expect(refreshCursor()).toBeUndefined();
  expect(refreshCursor(page)).toEqual({ after: 0 });
  expect(refreshCursor({ ...page, older: true })).toEqual({ after: 9 });
  for (const invalid of [
    { worker: "different" },
    { taskId: "f".repeat(32) },
    { items: [reply, first] },
    { items: [reply, reply] },
    { items: [{ ...reply, assignment: true }] },
    { items: [{ ...reply, final: "turn-id" }] },
    { items: [{ ...first, final: true }] },
    { items: [{ ...first, assignment: false, final: true }] },
    { items: [{ ...reply, from: "other" }] },
    { items: [{ ...reply, to: "other" }] },
    { items: [{ ...reply, from: chain.owner }] },
    { items: [{ ...first, status: "unknown" }] },
    { items: [{ ...first, text: "" }] },
    { items: [{ ...first, text: "a".repeat(8193) }] },
    {
      items: Array.from({ length: 13 }, (_, seq) => ({
        ...first,
        seq: seq + 1,
      })),
    },
  ]) {
    expect(() => exchange({ ...page, ...invalid }, chain, worker)).toThrow();
  }
  const both = {
    ...page,
    worker: null,
    items: [first, { ...reply, from: "sibling" }],
  };
  expect(exchange(both, chain, null).items).toHaveLength(2);
});

test("duplicate names keep a stable distinction across reordering and archive changes", () => {
  const one = { id: "a", title: "Long name ".repeat(20) };
  const two = { ...one, id: "b", archived: true };
  const chats = graphChats([two, one]);
  expect(chats.get("b")?.archived).toBe(true);
  expect(chats.get("b")?.label).not.toBe(chats.get("a")?.label);
  expect(graphChats([one, two]).get("b")).toEqual(chats.get("b"));
  expect(graphChats([one]).get("a")?.label).toBe(one.title);
});

test("active delegation wins over history, ordinary running chats and offline machines", () => {
  const nodes = [target, { ...target, nodeId: "lab" }];
  const active = (nodeId: string) => ({
    turns: { same: { delegated: nodeId === "lab", status: "running" } },
  });
  expect(initialComputer(nodes, "studio", active)).toBe("lab");
  expect(initialComputer(nodes, "studio", () => active("lab"))).toBe("studio");
  expect(initialComputer(nodes, "lab", () => undefined)).toBe("lab");
  nodes[1].supportsGraph = false;
  expect(initialComputer(nodes, "lab", active)).toBe("studio");
  nodes[1].supportsGraph = true;
  nodes[1].online = false;
  expect(initialComputer(nodes, "lab", active)).toBe("studio");
});
