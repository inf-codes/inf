import { isObject, type Json } from "@inf.codes/plugin-sdk";

export const kinds = [
  "fact",
  "preference",
  "decision",
  "procedure",
  "episode",
  "reference",
] as const;

export type Summary = {
  id: string;
  scope: "global" | "project";
  projectId: string | null;
  name: string;
  summary: string;
  kind: (typeof kinds)[number];
  tags: string[];
  importance: number;
  pinned: boolean;
  version: number;
  updatedAt: number;
};

export type Memory = Summary & {
  details: string;
  sourceChatId: string | null;
  writeReason: string;
  createdAt: number;
};

function isSummary(value: Json): value is Summary {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    !!value.id &&
    ((value.scope === "global" && value.projectId === null) ||
      (value.scope === "project" &&
        typeof value.projectId === "string" &&
        !!value.projectId)) &&
    typeof value.name === "string" &&
    typeof value.summary === "string" &&
    kinds.some((kind) => kind === value.kind) &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string") &&
    typeof value.pinned === "boolean" &&
    Number.isInteger(value.importance) &&
    Number(value.importance) >= 0 &&
    Number(value.importance) <= 100 &&
    Number.isSafeInteger(value.version) &&
    Number(value.version) > 0 &&
    Number.isSafeInteger(value.updatedAt)
  );
}

export function isMemory(value: Json): value is Memory {
  return (
    isObject(value) &&
    typeof value.details === "string" &&
    (value.sourceChatId === null || typeof value.sourceChatId === "string") &&
    typeof value.writeReason === "string" &&
    Number.isSafeInteger(value.createdAt) &&
    isSummary(value)
  );
}

export function readPage(value: Json) {
  if (
    !isObject(value) ||
    !Array.isArray(value.memories) ||
    !value.memories.every(isSummary) ||
    !Number.isSafeInteger(value.total) ||
    Number(value.total) < value.memories.length
  )
    return null;
  return { entries: value.memories, total: Number(value.total) };
}

export function readHistory(value: Json, item: Summary) {
  if (
    !isObject(value) ||
    !Array.isArray(value.history) ||
    !Number.isSafeInteger(value.total) ||
    Number(value.total) < value.history.length
  )
    return null;
  const entries: Memory[] = [];
  for (const row of value.history) {
    if (
      !isObject(row) ||
      !isMemory(row.memory) ||
      row.memory.id !== item.id ||
      row.memory.projectId !== item.projectId
    )
      return null;
    entries.push(row.memory);
  }
  return { entries, total: Number(value.total) };
}

export function target(item: Summary) {
  return { id: item.id, ...(item.projectId && { projectId: item.projectId }) };
}
