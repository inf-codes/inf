import type { Delivery, Status } from "@inf.codes/plugin-inf-control/overview";

export type Edge = {
  worker: string;
  tasks: number;
  sent: Status | null;
  reply: Status | null;
};
export type Chain = {
  id: string;
  owner: string;
  closed: boolean;
  edges: Edge[];
  messages: Delivery[];
  received: Status | null;
};

// Each coordinator has a diagram. A worker can delegate further in the
// same chain. Replies carry the roles even if the assignment left history.
export function chains(rows: Delivery[]) {
  const groups = new Map<string, Delivery[]>();
  for (const row of rows) {
    const key = `${row.chainId}/${row.coordinator}`;
    const messages = groups.get(key) ?? [];
    messages.push(row);
    groups.set(key, messages);
  }
  const result: Chain[] = [];
  for (const [id, messages] of groups) {
    messages.sort((a, b) => a.seq - b.seq);
    const owner = messages[0].coordinator;
    const workers = new Map<string, Edge>();
    const tasks = new Set<string>();
    let received: Status | null = null;
    for (const row of messages) {
      const edge = workers.get(row.worker) ?? {
        worker: row.worker,
        tasks: 0,
        sent: null,
        reply: null,
      };
      if (!tasks.has(row.taskId)) {
        edge.tasks++;
        tasks.add(row.taskId);
      }
      if (row.from === owner) edge.sent = row.status;
      else edge.reply = received = row.status;
      workers.set(row.worker, edge);
    }
    result.push({
      id,
      owner,
      edges: [...workers.values()],
      received,
      messages,
      closed: messages.some((row) => row.stopped || row.status === "stopped"),
    });
  }
  return result.sort((a, b) => b.messages[0].seq - a.messages[0].seq);
}
