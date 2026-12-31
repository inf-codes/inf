import {
  type Input,
  type Json,
  type PluginContext,
  PluginError,
} from "@inf.codes/plugin-sdk/server";
import {
  type Choice,
  type Detail,
  type Kind,
  type Note,
  type Page,
  type Pull,
  type Reference,
  type Repo,
  type Summary,
  validRepo,
} from "./model.ts";

export function fail(message: string, code = "invalid_params"): never {
  throw new PluginError(code, message);
}

function malformed(): never {
  fail(
    "GitHub returned an incomplete response. Refresh and check your access.",
    "github_response",
  );
}

export function object(value: unknown): Input {
  if (!value || Array.isArray(value) || typeof value !== "object") malformed();
  return value as Input;
}

export function string(value: unknown): string {
  return typeof value === "string" ? value : malformed();
}

export function idOf(value: unknown) {
  return string(object(value).id) || malformed();
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : malformed();
}

function flag(value: unknown) {
  return typeof value === "boolean" ? value : malformed();
}

function nodes<T>(value: unknown, map: (node: Input) => T): T[] {
  const { nodes } = object(value);
  if (!Array.isArray(nodes)) malformed();
  return nodes.map((node) => map(object(node)));
}

export const forward = "pageInfo { more: hasNextPage cursor: endCursor }";
export const backward =
  "pageInfo { more: hasPreviousPage cursor: startCursor }";

export function page<T>(
  value: unknown,
  after: string | null,
  map: (node: Input) => T,
): Page<T> {
  const { more, cursor } = object(object(value).pageInfo);
  const next = flag(more) ? string(cursor) : null;
  if (next !== null && (!next.trim() || next === after || next.length > 1024))
    malformed();
  return { nodes: nodes(value, map), next };
}

// Only named, plugin-owned documents reach Core. Never relay GitHub error text,
// response fragments, or transport diagnostics containing request data.
export async function graphql(
  ctx: PluginContext,
  query: string,
  variables: Record<string, Json>,
) {
  const result = await ctx.http
    .request({ endpoint: "graphql", body: { query, variables } })
    .catch((error: unknown) => {
      if (error instanceof PluginError) {
        if (error.code === "http_limit")
          fail(
            "GitHub response or request exceeded the size limit.",
            "github_limit",
          );
        if (
          error.code === "invalid_secret" ||
          error.code === "secret_missing" ||
          /\b401\b/.test(error.message)
        )
          authError();
        if (/\b429\b/.test(error.message)) rateError();
        if (/\b403\b/.test(error.message)) forbidden();
      }
      fail(
        "Could not reach GitHub. Check the connection and token access.",
        "github_http",
      );
    });
  if (result.status === 401) authError();
  if (result.status === 403) forbidden();
  if (result.status === 429) rateError();
  if (result.status !== 200) fail("GitHub request failed.", "github_http");
  const body = object(result.body);
  if (body.errors !== undefined) {
    if (!Array.isArray(body.errors)) malformed();
    if (body.errors.length) {
      const types = body.errors.map((e) => object(e).type);
      if (types.includes("RATE_LIMITED")) rateError();
      if (types.includes("FORBIDDEN")) forbidden();
      if (types.includes("NOT_FOUND")) missing();
      fail(
        "GitHub rejected the request. Check the selected repository, permissions and input.",
        "github_error",
      );
    }
  }
  return object(body.data);
}

function authError(): never {
  fail(
    "Check github/token in Settings → Secrets on this computer.",
    "github_auth",
  );
}
function rateError(): never {
  fail("GitHub rate limit reached. Try again later.", "github_rate");
}
function forbidden(): never {
  fail(
    "GitHub denied access. Check token permissions and rate limits.",
    "github_forbidden",
  );
}
function missing(): never {
  fail(
    "Repository or item unavailable. Check its name and token access.",
    "github_missing",
  );
}

export const repoFields = "id nameWithOwner hasIssuesEnabled isArchived";

export function repository(node: Input): Repo {
  const name = string(node.nameWithOwner);
  if (!validRepo(name)) malformed();
  return {
    name,
    issues: flag(node.hasIssuesEnabled),
    archived: flag(node.isArchived),
  };
}

export async function inRepo(
  ctx: PluginContext,
  repo: string,
  query: string,
  variables: Record<string, Json> = {},
) {
  const [owner, name] = repo.split("/");
  const data = await graphql(ctx, query, { owner, name, ...variables });
  const result = object(data.repository ?? missing());
  if (string(result.nameWithOwner).toLowerCase() !== repo.toLowerCase()) {
    fail(
      "This repository has moved. Select it again by its current name.",
      "github_moved",
    );
  }
  return result;
}

export function choice(node: Input): Choice {
  return { id: idOf(node), name: string(node.name) || malformed() };
}

function author(node: Input) {
  return node.author === null ? "ghost" : string(object(node.author).login);
}

export function note(node: Input): Note {
  return {
    id: idOf(node),
    author: author(node),
    body: string(node.body),
    createdAt: string(node.createdAt),
    ...(node.state === undefined ? {} : { state: string(node.state) }),
  };
}

export function file(node: Input) {
  return {
    path: string(node.path),
    additions: count(node.additions),
    deletions: count(node.deletions),
  };
}

const basic =
  "id number state title updatedAt author { login } comments { totalCount }";
const assignees = "assignees(first: 100) { nodes { id name: login } }";
export const preview = `${basic} labels(first: 5) { nodes { id name } } ${assignees}`;
const full = `${basic} body labels(first: 100) { nodes { id name } } ${assignees}`;
const prFields =
  "baseRefName headRefName baseRefOid headRefOid additions deletions changedFiles reviewDecision isDraft mergeable";

export function summary(node: Input, kind: Kind): Summary {
  const state = node.state;
  if (
    state !== "OPEN" &&
    state !== "CLOSED" &&
    !(kind === "pr" && state === "MERGED")
  )
    malformed();
  return {
    id: idOf(node),
    number: count(node.number) || malformed(),
    state,
    title: string(node.title),
    updatedAt: string(node.updatedAt),
    author: author(node),
    commentCount: count(object(node.comments).totalCount),
    labels: nodes(node.labels, choice),
    assignees: nodes(node.assignees, choice),
  };
}

function pull(node: Input): Pull {
  return {
    baseRefName: string(node.baseRefName),
    headRefName: string(node.headRefName),
    baseRefOid: string(node.baseRefOid),
    headRefOid: string(node.headRefOid),
    additions: count(node.additions),
    deletions: count(node.deletions),
    changedFiles: count(node.changedFiles),
    isDraft: flag(node.isDraft),
    reviewDecision:
      node.reviewDecision === null ? null : string(node.reviewDecision),
    mergeable: string(node.mergeable),
  };
}

export async function item(
  ctx: PluginContext,
  ref: Reference,
  fields: string,
  after?: string | null,
) {
  const field = ref.kind === "issue" ? "issue" : "pullRequest";
  const repo = await inRepo(
    ctx,
    ref.repo,
    `query Item($owner: String!, $name: String!, $number: Int!${after === undefined ? "" : ", $after: String"}) {
    repository(owner: $owner, name: $name) {
      nameWithOwner item: ${field}(number: $number) { id number ${fields} }
    }
  }`,
    { number: ref.number, ...(after === undefined ? {} : { after }) },
  );
  const result = object(repo.item ?? missing());
  if (result.number !== ref.number) malformed();
  return result;
}

export async function detail(
  ctx: PluginContext,
  ref: Reference,
): Promise<Detail> {
  const node = await item(
    ctx,
    ref,
    ref.kind === "issue" ? full : `${full} ${prFields}`,
  );
  const data = summary(node, ref.kind);
  const rows = await ctx.db.all<{ chatId: string }>({
    sql: "SELECT chatId FROM launches WHERE repo=? AND itemId=? ORDER BY rowid DESC LIMIT 10",
    params: [ref.repo, data.id],
  });
  return {
    ...data,
    body: string(node.body),
    chats: rows.map((row) => row.chatId),
    ...(ref.kind === "pr" ? { pull: pull(node) } : {}),
  };
}
