import { expect, test } from "bun:test";
import { visibleItems } from "../../../plugins/chat-list/chat-tree";
import { groupChats, type Row } from "../../../plugins/chat-list/directory";

function row(
  id: string,
  parentChatId?: string,
  nodeId = "local",
  workspaceId = "workspace",
): Row {
  return {
    chat: { id, parentChatId, title: id, revision: 1, workspaceId },
    source: {
      peer: nodeId === "local" ? null : nodeId,
      name: nodeId,
      index: {
        identity: { nodeId, deviceId: nodeId, networkId: "network" },
        chats: [],
        workspaces: [],
        projects: [],
        cursor: 0,
        files: undefined,
        last: new Map(),
        providers: new Map(),
      },
    },
  };
}

test("a recent reply moves its whole branch forward, pinning moves it just once", () => {
  const first = row("first");
  const second = row("second");
  const nested = row("nested", "first");
  const reply = row("reply", "nested");
  reply.chat.updatedAt = Date.now();
  const rows = [first, nested, second, reply];
  const [today, earlier] = groupChats(rows, "recent");
  expect(today.label).toBe("Today");
  expect(today.rows.map((item) => [item.row.chat.id, item.depth])).toEqual([
    ["first", 0],
    ["nested", 1],
    ["reply", 2],
  ]);
  expect(earlier.rows.map((item) => item.row.chat.id)).toEqual(["second"]);
  const items = groupChats(rows, "project")[0].rows;
  expect(
    visibleItems(items, new Set([items[0].key])).map(
      (item) => item.row.chat.id,
    ),
  ).toEqual(["first", "second"]);
  nested.chat.pinned = true;
  const [pinned, rest] = groupChats(rows, "project");
  expect(pinned.label).toBe("Pinned");
  expect(pinned.rows.map((item) => item.row.chat.id)).toEqual([
    "nested",
    "reply",
  ]);
  expect(rest.rows.map((item) => item.row.chat.id)).toEqual([
    "second",
    "first",
  ]);
});

test("a missing or filtered parent cannot be replaced by a chat from another computer or workspace", () => {
  const rows = [
    row("p"),
    row("remote", "p", "mac"),
    row("elsewhere", "p", "local", "other"),
    row("orphan", "hidden"),
  ];
  const items = groupChats(rows, "project")[0].rows;
  expect(items.map((item) => item.depth)).toEqual([0, 0, 0, 0]);
  const remote = row("p", undefined, "mac");
  const nested = groupChats([...rows, remote], "project")[0].rows;
  expect(
    nested.filter((item) => item.depth === 1).map((item) => item.row.chat.id),
  ).toEqual(["remote"]);
  expect(nested[0].row).toBe(remote);
});

test("tree guides stop at the last sibling and survive a folded branch", () => {
  const nested = row("nested", "first");
  nested.chat.updatedAt = Date.now();
  const grouped = groupChats(
    [
      row("root"),
      row("first", "root"),
      nested,
      row("last", "root"),
      row("tail", "last"),
    ],
    "active",
    true,
  )[0].rows;
  expect(grouped.map((item) => [item.row.chat.id, item.guides])).toEqual([
    ["root", []],
    ["first", [true]],
    ["nested", [true, false]],
    ["last", [false]],
    ["tail", [false, false]],
  ]);
  expect(
    visibleItems(grouped, new Set([grouped[1].key])).map((item) => item.guides),
  ).toEqual([[], [true], [false], [false, false]]);
});

test("a cycle in a remote snapshot terminates and long chains use no recursive calls", () => {
  const cycle = groupChats([row("a", "b"), row("b", "a")], "project")[0].rows;
  expect(cycle.map((item) => item.depth)).toEqual([0, 1]);
  const chain = Array.from({ length: 5000 }, (_, i) =>
    row(String(i), i ? String(i - 1) : undefined),
  );
  const last = groupChats(chain, "project")[0].rows.at(-1);
  expect(last?.depth).toBe(chain.length - 1);
  expect(last?.guides).toHaveLength(4);
});

test("a request propagates through every folded level without overriding other turn states", () => {
  const parent = row("p");
  const child = row("child", "p");
  const task = row("task", "child");
  const peer = row("p", undefined, "another");
  const update = () =>
    groupChats([parent, child, task, peer], "active", true)[0].rows;
  child.turn = {
    id: "running",
    status: "running",
    providerId: "echo",
    subagents: undefined,
  };
  task.turn = {
    id: "ask",
    status: "waiting_for_input",
    providerId: "echo",
    subagents: undefined,
  };
  const items = update();
  expect(items.map((x) => x.childState)).toEqual([
    "waiting",
    "waiting",
    "idle",
    "idle",
  ]);
  expect(items[0].row).toBe(parent);
  expect(items[3].row).toBe(peer);
  expect(child.turn.status).toBe("running");
  task.turn.status = "completed";
  expect(update().find((x) => x.row === parent)?.childState).toBe("running");
  child.turn.subagents = [
    { id: "a", name: "Check", status: "waiting", task: "Check build" },
  ];
  expect(update()[0].childState).toBe("waiting");
  child.source.offline = true;
  expect(update().find((x) => x.row === parent)?.childState).toBe("idle");
  child.source.offline = false;
  child.turn.status = "cancelled";
  expect(update().find((x) => x.row === parent)?.childState).toBe("idle");
});
