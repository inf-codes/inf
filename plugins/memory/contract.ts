export const pluginId = "inf.memory";
export const kinds = [
  "fact",
  "preference",
  "decision",
  "procedure",
  "episode",
  "reference",
] as const;
export type Kind = (typeof kinds)[number];
export type Scope = "global" | "project";
export const pageSize = 20;
export const limits = {
  query: 240,
  name: 80,
  summary: 400,
  details: 16_000,
  tags: 20,
  reason: 500,
  catalog: 3_900,
};

export type Summary = {
  id: string;
  version: number;
  scope: Scope;
  projectId: string | null;
  name: string;
  summary: string;
  kind: Kind;
  tags: string[];
  importance: number;
  pinned: boolean;
  updatedAt: number;
};

export type Memory = Summary & {
  details: string;
  reason: string;
  sourceChatId: string | null;
  sourceTurnId: string | null;
  createdAt: number;
};

export type Page = { memories: Summary[]; nextOffset?: number };
