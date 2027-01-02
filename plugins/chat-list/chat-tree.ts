import type { Row } from "./directory";

export type Attention = "idle" | "running" | "waiting";

export function agentStatus(row: Row, status: string) {
  if (row.source.offline) return "offline";
  const turn = row.turn?.status;
  // A cancelled or failed turn can leave its last agent report unchanged.
  if (
    turn &&
    turn !== "running" &&
    turn !== "waiting_for_input" &&
    (status === "waiting" ||
      status === "waiting_for_input" ||
      status === "running")
  )
    return turn;
  return status;
}

export function agentAttention(row: Row): Attention {
  let state: Attention = "idle";
  for (const agent of row.turn?.subagents ?? []) {
    const status = agentStatus(row, agent.status);
    if (status === "waiting" || status === "waiting_for_input")
      return "waiting";
    if (status === "running") state = "running";
  }
  return state;
}

function attention(row: Row): Attention {
  if (row.source.offline) return "idle";
  if (
    row.turn?.status === "waiting_for_input" ||
    agentAttention(row) === "waiting"
  )
    return "waiting";
  return row.turn?.status === "running" ? "running" : "idle";
}

function combine(left: Attention, right: Attention): Attention {
  if (left === "waiting" || right === "waiting") return "waiting";
  if (left === "running" || right === "running") return "running";
  return "idle";
}

function rowKey(row: Row, id = row.chat.id) {
  const { networkId, nodeId } = row.source.index.identity;
  return JSON.stringify([
    networkId,
    nodeId,
    row.source.peer,
    row.chat.workspaceId,
    id,
  ]);
}

type Branch = {
  key: string;
  row: Row;
  latest: Row;
  children: Branch[];
  childState: Attention;
};

// Input is already filtered and ordered by activity. Attach each missing path
// once, so an active descendant brings its whole thread forward. Pinned chats
// get their own root in Pinned. Missing parents never hide a matching result.
export function chatTree(ordered: Row[]) {
  const rows = new Map(ordered.map((row) => [rowKey(row), row]));
  const placed = new Map<string, Branch>();
  const roots: Branch[] = [];
  const orderedBranches: Branch[] = [];
  for (const [key, latest] of rows) {
    if (placed.has(key)) continue;
    const path: Branch[] = [];
    let row: Row | undefined = latest;
    let children = roots;
    while (row) {
      const current = rowKey(row);
      const parent = placed.get(current);
      if (parent) {
        // A corrupt or older peer must not make a cycle disappear or loop.
        if (parent.latest !== latest) children = parent.children;
        break;
      }
      const branch: Branch = {
        key: current,
        row,
        latest,
        children: [],
        childState: "idle",
      };
      path.push(branch);
      placed.set(current, branch);
      if (row.chat.pinned || !row.chat.parentChatId) break;
      row = rows.get(rowKey(row, row.chat.parentChatId));
    }
    for (const branch of path.reverse()) {
      orderedBranches.push(branch);
      children.push(branch);
      children = branch.children;
    }
  }
  // Each child contributes once even for deep, folded conversations. Only
  // the badge inherits this state. The chat's own status stays independent.
  for (const branch of orderedBranches.reverse()) {
    for (const child of branch.children) {
      branch.childState = combine(
        branch.childState,
        combine(attention(child.row), child.childState),
      );
    }
  }
  return roots;
}

export type TreeItem = {
  row: Row;
  key: string;
  depth: number;
  /** Sibling continuation lines for the visible levels of indentation. */
  guides: boolean[];
  childCount: number;
  childState: Attention;
};

export function needsYou(item: Pick<TreeItem, "row" | "childState">) {
  return item.childState === "waiting" || attention(item.row) === "waiting";
}

export function* thread(root: Branch): Generator<TreeItem> {
  const stack = [{ branch: root, depth: 0, guides: [] as boolean[] }];
  while (stack.length) {
    const next = stack.pop();
    if (!next) break;
    const {
      branch: { row, key, children, childState },
      depth,
      guides,
    } = next;
    yield { row, key, depth, guides, childCount: children.length, childState };
    for (let i = children.length - 1; i >= 0; i--)
      stack.push({
        branch: children[i],
        depth: depth + 1,
        // Cap the visual indent so even deep threads have room for the title.
        guides: depth < 4 ? [...guides, i < children.length - 1] : guides,
      });
  }
}

export function visibleItems(items: TreeItem[], collapsed: Set<string>) {
  let hiddenBelow = Infinity;
  return items.filter(({ depth, key }) => {
    if (depth > hiddenBelow) return false;
    hiddenBelow = collapsed.has(key) ? depth : Infinity;
    return true;
  });
}
