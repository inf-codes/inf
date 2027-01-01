export const pluginId = "inf.github";
export const freehand = "inf.provider-freehand";
export type Kind = "issue" | "pr";
export type State = "OPEN" | "CLOSED" | "MERGED";
export type Field = "labels" | "assignees";
export type Page<T> = { nodes: T[]; next: string | null };
export type Repo = { name: string; issues: boolean; archived: boolean };
export type ProjectRepo = {
  id: string;
  name: string;
  path: string;
  repo: string;
  workspaceId: string;
};
export type Choice = { id: string; name: string };
export type Reference = { repo: string; kind: Kind; number: number };
export type Summary = {
  id: string;
  number: number;
  title: string;
  state: State;
  author: string;
  updatedAt: string;
  commentCount: number;
  labels: Choice[];
  assignees: Choice[];
};
export type WorkItem = Summary & {
  repo: string;
  reviewers: string[];
  checks: string | null;
  mergeable: string | null;
  draft: boolean;
};
export type Note = {
  id: string;
  author: string;
  createdAt: string;
  body: string;
  state?: string;
};
export type ChangedFile = {
  path: string;
  additions: number;
  deletions: number;
};
export type Pull = {
  baseRefName: string;
  headRefName: string;
  baseRefOid: string;
  headRefOid: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  isDraft: boolean;
  reviewDecision: string | null;
  mergeable: string;
  reviewers?: string[];
  checks?: {
    total: number;
    state: string;
    nodes: { name: string; state: string; url?: string }[];
  } | null;
};
export type Detail = Summary & {
  body: string;
  pull?: Pull;
  chats: string[];
};
export type Targets = {
  workspaces: { id: string; path: string }[];
  providers: { id: string; name: string }[];
  previous: { workspaceId: string; providerId: string } | null;
};
export type Status = {
  configured: boolean;
  revision: number | `gh:${string}`;
  unavailable?: boolean;
  tokenRevision?: number;
  tokenError?: "rejected" | "unverified";
};
export type ItemPage = Page<Summary> & { repository: Repo };

// GitHub can move a recently edited row across a cursor between page reads.
export type Row = { id: string } | { path: string } | { name: string };
export function appendPage<T extends Page<Row>>(previous: T, next: T): T {
  const rows = new Map<string, Row>();
  for (const row of [...previous.nodes, ...next.nodes]) {
    const key = "id" in row ? row.id : "path" in row ? row.path : row.name;
    rows.set(key, row);
  }
  return { ...next, nodes: [...rows.values()] };
}

export function validRepo(name: string) {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\/[a-zA-Z0-9._-]{1,100}$/.test(name) &&
    !/\/\.{1,2}$/.test(name)
  );
}

export function link({ repo, kind, number }: Reference) {
  return `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`;
}
