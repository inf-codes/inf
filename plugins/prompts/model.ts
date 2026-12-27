import {
  type AppState,
  collection,
  isObject,
  type Json,
  type PluginContext,
  type Sourced,
} from "@inf.codes/plugin-sdk";

interface Prompt {
  id: string;
  title: string;
  text: string;
  archived: boolean;
  version: number;
}

export type PromptRow = Sourced<Prompt>;

export interface Draft {
  nodeId: string;
  title: string;
  text: string;
  // Keep the version that the user started editing, even if a new snapshot arrives.
  original?: { key: string; version: number };
}

function readPrompts(data: Json): Prompt[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (
      !isObject(item) ||
      typeof item.id !== "string" ||
      !item.id ||
      typeof item.title !== "string" ||
      typeof item.text !== "string" ||
      typeof item.archived !== "boolean" ||
      typeof item.version !== "number" ||
      !Number.isInteger(item.version) ||
      item.version < 1 ||
      item.version > 0xffffffff
    )
      return [];
    const { id, title, text, archived, version } = item;
    return [{ id, title, text, archived, version }];
  });
}

export function prompts(context: PluginContext) {
  return collection(context, "prompts", readPrompts);
}

export function destinations(state: AppState) {
  // A machine publishes its first prompts snapshot only after the first create.
  const sources = state.catalog.get("prompts")?.sources ?? [];
  return sources
    .filter((id) => state.nodes[id]?.online)
    .sort(
      (a, b) =>
        Number(b === state.local) - Number(a === state.local) ||
        a.localeCompare(b),
    );
}

export function search(rows: PromptRow[], query: string, archived = false) {
  if (!query.trim())
    return rows.filter((row) => row.item.archived === archived);
  const terms = query.trim().toLowerCase().split(/\s+/);
  return rows.filter(({ item, nodeId }) => {
    if (item.archived !== archived) return false;
    const text = [item.title, item.text, nodeId].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function edit(row: PromptRow): Draft {
  const { title, text, version } = row.item;
  return {
    nodeId: row.nodeId,
    title,
    text,
    original: { key: row.key, version },
  };
}

export function inspect(draft: Draft, rows: PromptRow[], targets: string[]) {
  const original = draft.original;
  const current =
    original &&
    rows.find((row) => row.key === original.key && row.nodeId === draft.nodeId);
  const online = targets.includes(draft.nodeId);
  const conflict = Boolean(
    original && online && current?.item.version !== original.version,
  );
  // Rust counts Unicode scalars, whereas HTML maxLength counts UTF-16 code units.
  const titleLength = Array.from(draft.title.trim()).length;
  const textLength = Array.from(draft.text).length;
  const valid =
    titleLength > 0 &&
    titleLength <= 120 &&
    !!draft.text.trim() &&
    textLength <= 4096;
  return { online, conflict, current, titleLength, textLength, valid };
}

export function save(context: PluginContext, draft: Draft) {
  const { current, online, conflict, valid } = inspect(
    draft,
    prompts(context),
    destinations(context.state),
  );
  if (!online) throw new Error("offline");
  if (conflict) throw new Error("busy");
  if (!valid) throw new Error("invalid_payload");
  const fields = { title: draft.title.trim(), text: draft.text };
  if (draft.original && current) {
    return current.call("update", {
      ...fields,
      id: current.item.id,
      version: draft.original.version,
    });
  }
  return context.dispatch(draft.nodeId, {
    plugin: "prompts",
    action: "create",
    payload: fields,
  });
}

export function archive({ item, online, call }: PromptRow) {
  if (!online) throw new Error("offline");
  return call("archive", {
    id: item.id,
    version: item.version,
    archived: !item.archived,
  });
}

export function failure(reason: unknown) {
  switch (reason instanceof Error ? reason.message : reason) {
    case "offline":
      return "offlineError";
    case "busy":
      return "conflict";
    case "outcome_unknown":
      return "unknown";
    case "invalid_payload":
      return "capacity";
    default:
      return "failed";
  }
}
