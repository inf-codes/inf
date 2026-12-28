import { isObject, type Json } from "@inf.codes/plugin-sdk";
import { type Owner, statuses } from "./model";

export type Status = (typeof statuses)[number];
export type Chain = {
  taskId: string;
  owner: string;
  occurrence: number;
  began: number;
  active: boolean;
  closed: boolean;
};
export type Edge = {
  worker: string;
  tasks: number;
  sent: Status;
  reply: Status | null;
};
export type Diagram = {
  chain: Chain;
  edges: Edge[];
  focus: string;
  received: Status | null;
  page: number;
  pages: number;
};
export type Overview = {
  items: Chain[];
  selected: Diagram | null;
  more: boolean;
};
export type Message = {
  seq: number;
  taskId: string;
  from: string;
  to: string;
  text: string;
  status: Status;
  assignment: boolean;
  final?: true;
};
export type Exchange = { items: Message[]; newer: boolean; older: boolean };
// Keep the first visible entry when an initially short exchange grows past
// one page. There may be unrelated journal entries before that first row.
export function refreshCursor(page?: Exchange) {
  const first = page?.items[0];
  if (!first) return;
  return { after: page.older ? first.seq - 1 : 0 };
}

export type GraphChat = {
  id: string;
  title: string;
  label: string;
  archived: boolean;
};

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function chat(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}
function task(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
function status(value: unknown): value is Status {
  return statuses.some((state) => state === value);
}
export function active(value: Status | null) {
  return value === "pending" || value === "admitted";
}

// Choose once on entry, using only the turn headers already on this device.
// The graph query itself remains scoped to a single selected computer.
export function initialComputer(
  nodes: Owner[],
  preferred: string | null | undefined,
  providers: (node: string) => Json | undefined,
) {
  const online = nodes.filter((row) => row.online && row.supportsGraph);
  const current = online.find((row) => row.nodeId === preferred);
  const available = online.filter((row) => row.revision);
  const busy = available.filter(({ nodeId }) => {
    const data = providers(nodeId);
    if (!isObject(data) || !isObject(data.turns)) return false;
    return Object.values(data.turns).some(
      (turn) =>
        isObject(turn) &&
        turn.delegated === true &&
        (turn.status === "running" ||
          turn.status === "queued" ||
          turn.status === "waiting"),
    );
  });
  return (
    busy.find((row) => row === current) ??
    busy[0] ??
    (current?.revision ? current : available[0]) ??
    current ??
    online[0] ??
    nodes.find((row) => row.online && row.nodeId === preferred) ??
    nodes.find((row) => row.online) ??
    nodes[0]
  )?.nodeId;
}

export function deliveryLabel(status: Status | null, coordinator = false) {
  switch (status) {
    case null:
      return "graph.noReplies";
    case "pending":
      return coordinator ? "graph.queuedReply" : "graph.waiting";
    case "admitted":
      return coordinator ? "graph.liveReply" : "graph.active";
    case "completed":
      return coordinator ? "graph.received" : "graph.ready";
    default:
      return `status.${status}`;
  }
}

function chain(row: Json): row is Chain {
  return (
    isObject(row) &&
    task(row.taskId) &&
    chat(row.owner) &&
    natural(row.occurrence) &&
    row.occurrence > 0 &&
    natural(row.began) &&
    row.began <= 8.64e15 &&
    typeof row.active === "boolean" &&
    typeof row.closed === "boolean" &&
    !(row.active && row.closed)
  );
}

function edge(row: Json): row is Edge {
  return (
    isObject(row) &&
    chat(row.worker) &&
    natural(row.tasks) &&
    row.tasks > 0 &&
    status(row.sent) &&
    (row.reply === null || status(row.reply))
  );
}

function diagram(row: Json): row is Diagram {
  if (
    !isObject(row) ||
    !chain(row.chain) ||
    !chat(row.focus) ||
    !natural(row.page) ||
    !natural(row.pages) ||
    row.page >= row.pages ||
    !(row.received === null || status(row.received)) ||
    !Array.isArray(row.edges) ||
    !row.edges.length ||
    row.edges.length > 8 ||
    !row.edges.every(edge)
  )
    return false;
  const ids = new Set(row.edges.map((item) => item.worker));
  return ids.size === row.edges.length && !ids.has(row.chain.owner);
}

export function graphData(response: Json, target: Owner) {
  if (
    !isObject(response) ||
    response.nodeId !== target.nodeId ||
    response.scope !== target.scope ||
    response.epoch !== target.epoch ||
    !Array.isArray(response.installation) ||
    response.installation.length !== 2 ||
    response.installation[0] !== target.installation[0] ||
    response.installation[1] !== target.installation[1] ||
    !isObject(response.data)
  )
    throw Error("invalid_graph_owner");
  return response.data;
}

export function overview(value: Json): Overview {
  if (
    !isObject(value) ||
    value.kind !== "overview" ||
    typeof value.more !== "boolean" ||
    !Array.isArray(value.items) ||
    value.items.length > 24 ||
    !value.items.every(chain) ||
    new Set(value.items.map((row) => row.taskId)).size !== value.items.length ||
    !(value.selected === null || diagram(value.selected)) ||
    (value.selected === null && value.items.length !== 0)
  )
    throw Error("invalid_graph");
  return { items: value.items, selected: value.selected, more: value.more };
}

export function exchange(
  value: Json,
  selected: Chain,
  worker: string | null,
): Exchange {
  if (
    !isObject(value) ||
    value.kind !== "messages" ||
    value.taskId !== selected.taskId ||
    value.worker !== worker ||
    !Array.isArray(value.items) ||
    value.items.length > 12 ||
    typeof value.older !== "boolean" ||
    typeof value.newer !== "boolean"
  )
    throw Error("invalid_exchange");
  const items: Message[] = [];
  for (const row of value.items) {
    if (
      !isObject(row) ||
      !natural(row.seq) ||
      row.seq <= (items.at(-1)?.seq ?? 0) ||
      !chat(row.from) ||
      !chat(row.to) ||
      row.from === row.to ||
      !task(row.taskId) ||
      !status(row.status) ||
      typeof row.assignment !== "boolean" ||
      (row.final !== undefined &&
        (row.final !== true || row.to !== selected.owner || row.assignment)) ||
      typeof row.text !== "string" ||
      !row.text ||
      row.text.length > 8192 ||
      (row.from !== selected.owner && row.to !== selected.owner) ||
      (row.assignment && row.from !== selected.owner) ||
      (worker && row.from !== worker && row.to !== worker)
    )
      throw Error("invalid_delivery");
    items.push({
      seq: row.seq,
      taskId: row.taskId,
      from: row.from,
      to: row.to,
      status: row.status,
      text: row.text,
      assignment: row.assignment,
      ...(row.final && { final: true }),
    });
  }
  return { items, older: value.older, newer: value.newer };
}

// Resolve titles from this computer's current headers, including archives.
// Names are presentation only. A rename never moves an edge to another chat.
export function graphChats(data: Json | undefined) {
  const chats = new Map<string, GraphChat>();
  const names = new Map<string, GraphChat[]>();
  if (!Array.isArray(data)) return chats;
  for (const item of data) {
    if (
      !isObject(item) ||
      !chat(item.id) ||
      typeof item.title !== "string" ||
      !item.title
    )
      continue;
    const row = {
      id: item.id,
      title: item.title,
      label: item.title,
      archived: item.archived === true,
    };
    chats.set(row.id, row);
    const group = names.get(row.title) ?? [];
    group.push(row);
    names.set(row.title, group);
  }
  for (const group of names.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.id.localeCompare(b.id));
    group.forEach((row, index) => {
      row.label = `${index + 1} · ${row.title}`;
    });
  }
  return chats;
}
