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
  type Status,
  type Summary,
  validRepo,
} from "./model.ts";

const secret = { set: "github", key: "token" };
export type GitHubContext = PluginContext & {
  revision: Status["revision"];
  verified?: boolean;
};

export function fail(message: string, code = "invalid_params"): never {
  throw new PluginError(code, message);
}

export function malformed(): never {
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

export function flag(value: unknown) {
  return typeof value === "boolean" ? value : malformed();
}

export function nodes<T>(value: unknown, map: (node: Input) => T): T[] {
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

// Never pass API documents or user input in argv. The fixed gh operation
// reads a single JSON body from stdin and emits one compact JSON object.
async function cli(
  ctx: PluginContext,
  query: string,
  variables: Record<string, Json>,
) {
  const child = await ctx.process.spawn({ binary: "gh", operation: "graphql" });
  try {
    await child.write({ query, variables });
    await child.closeInput();
    return await child.read();
  } finally {
    await child.stop();
  }
}

export async function status(ctx: PluginContext): Promise<Status> {
  const { configured, revision } = await ctx.secrets.status(secret);
  if (configured) {
    try {
      const result = await http(ctx, "query Viewer { viewer { id } }", {});
      idOf(result.viewer);
      return { configured, revision };
    } catch (reason) {
      return {
        configured: false,
        revision,
        tokenError:
          reason instanceof PluginError && reason.code === "github_auth"
            ? "rejected"
            : "unverified",
      };
    }
  }
  try {
    const body = await cli(ctx, "query Viewer { viewer { id login } }", {});
    const id = idOf(data(body).viewer);
    return { configured: true, revision: `gh:${id}`, tokenRevision: revision };
  } catch (error) {
    return {
      configured: false,
      revision,
      ...(error instanceof PluginError && error.code === "binary_untrusted"
        ? { unavailable: true }
        : {}),
    };
  }
}

function changed(): never {
  fail("GitHub account changed. Reopen GitHub.", "github_auth");
}

function cliRevision(value: unknown): value is `gh:${string}` {
  return typeof value === "string" && /^gh:\S{1,256}$/.test(value);
}

export async function session(
  ctx: PluginContext,
  revision: unknown,
): Promise<GitHubContext> {
  const saved = await ctx.secrets.status(secret);
  if (saved.configured) {
    if (revision !== saved.revision) changed();
    return { ...ctx, revision: saved.revision };
  }
  if (!cliRevision(revision)) changed();
  return { ...ctx, revision };
}

// Only named, plugin-owned documents reach Core. Never relay GitHub error text,
// response fragments, or transport diagnostics containing request data.
export async function graphql(
  ctx: GitHubContext,
  query: string,
  variables: Record<string, Json>,
) {
  const read = query.startsWith("query ");
  if (!read) {
    // Every write must follow a successful target lookup in this RPC.
    if (!ctx.verified) changed();
    await session(ctx, ctx.revision);
  }
  if (typeof ctx.revision === "number") {
    const result = await http(ctx, query, variables);
    ctx.verified = true;
    return result;
  }
  const response = await cli(ctx, query, variables).catch(() =>
    fail(
      "GitHub CLI did not confirm the request. Check the connection and sign-in on this computer.",
      "github_cli",
    ),
  );
  const result = data(response);
  if (read) {
    // The target lookup and the active account must come from the same
    // response. Reject reads and pending writes from an older CLI session.
    if (`gh:${idOf(result.infViewer)}` !== ctx.revision) changed();
    ctx.verified = true;
  }
  return result;
}

async function http(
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
  return data(object(result.body));
}

function data(body: Input) {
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
    "GitHub denied access. Check account permissions and rate limits.",
    "github_forbidden",
  );
}
function missing(): never {
  fail(
    "Repository or item unavailable. Check its name and account access.",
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
  ctx: GitHubContext,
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
const prFields = `
  baseRefName headRefName baseRefOid headRefOid additions deletions changedFiles reviewDecision isDraft mergeable
  reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestReviews(first: 100) { nodes { author { login } } }
  commits(last: 1) { nodes { commit { statusCheckRollup {
    state
    contexts(first: 100) {
      totalCount
      nodes {
        __typename
        ... on CheckRun { name status conclusion detailsUrl url }
        ... on StatusContext { context state targetUrl }
      }
    }
  } } } }`;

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

// Connections and individual entries can be null for unavailable reviews or checks.
function available(value: unknown) {
  const rows = value == null ? null : object(value).nodes;
  if (rows == null) return [];
  if (!Array.isArray(rows)) malformed();
  return rows
    .slice(0, 100)
    .filter((row) => row != null)
    .map(object);
}

function reviewers(node: Input) {
  const names = new Set<string>();
  for (const { requestedReviewer } of available(node.reviewRequests)) {
    if (!requestedReviewer) continue;
    const { login, slug } = object(requestedReviewer);
    if (login || slug) names.add(string(login ?? slug));
  }
  for (const { author } of available(node.latestReviews)) {
    if (author) names.add(string(object(author).login));
  }
  return [...names];
}

// CI providers control these links. Reconstruct only known GitHub run paths,
// dropping any query strings, fragments and off-site targets.
function runLink(repo: string, value: unknown) {
  if (typeof value !== "string") return;
  const path = value.split(/[?#]/, 1)[0];
  const prefix = `https://github.com/${repo}/`;
  if (path.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase())
    return;
  const run = path.slice(prefix.length);
  if (/^(?:checks\/runs\/\d+|actions\/runs\/\d+(?:\/job\/\d+)?)$/.test(run))
    return prefix + run;
}

function checks(repo: string, node: Input): Pull["checks"] {
  const [last] = available(node.commits);
  const rollup = last?.commit && object(last.commit).statusCheckRollup;
  if (!rollup) return null;
  const { state, contexts } = object(rollup);
  if (contexts == null) return null;
  return {
    total: count(object(contexts).totalCount),
    state: string(state),
    nodes: available(contexts).map((entry) => {
      const run = entry.__typename === "CheckRun";
      if (!run && entry.__typename !== "StatusContext") malformed();
      const url = run
        ? (runLink(repo, entry.detailsUrl) ?? runLink(repo, entry.url))
        : runLink(repo, entry.targetUrl);
      return {
        name: string(run ? entry.name : entry.context),
        state: string(run ? (entry.conclusion ?? entry.status) : entry.state),
        ...(url ? { url } : {}),
      };
    }),
  };
}

function pull(node: Input, repo: string): Pull {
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
    reviewers: reviewers(node),
    checks: checks(repo, node),
  };
}

export async function item(
  ctx: GitHubContext,
  ref: Reference,
  fields: string,
  after?: string | null,
) {
  const field = ref.kind === "issue" ? "issue" : "pullRequest";
  const repo = await inRepo(
    ctx,
    ref.repo,
    `query Item($owner: String!, $name: String!, $number: Int!${after === undefined ? "" : ", $after: String"}) {
    infViewer: viewer { id }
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
  ctx: GitHubContext,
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
    ...(ref.kind === "pr" ? { pull: pull(node, ref.repo) } : {}),
  };
}
