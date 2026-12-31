import type { Input } from "@inf.codes/plugin-sdk/server";
import {
  fail,
  flag,
  forward,
  type GitHubContext,
  graphql,
  malformed,
  nodes,
  object,
  page,
  preview,
  string,
  summary,
} from "./graphql.ts";
import { type Kind, type Page, validRepo, type WorkItem } from "./model.ts";
import { requireProjects } from "./projects.ts";
import { searchTokens } from "./work-filter.ts";

// Scope, kind and state always come from validated fields. Search qualifiers
// can narrow the selection but cannot append repositories or boolean branches.
const qualifier =
  /^-?(?:author|assignee|label|review-requested|reviewed-by|involves|mentions|in|milestone|base|head|draft|review|status|created|updated|closed|merged|comments|sort|no|has|language|linked):/i;

function terms(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 256 || /[\p{Cc}\\()]/u.test(raw))
    fail(
      "Use up to 256 characters on one line without parentheses or backslashes.",
    );
  const tokens = searchTokens(raw);
  for (const token of tokens) {
    if (token.includes('"') && !/^(?:-?[a-z-]+:)?"[^"]+"$/i.test(token))
      fail("Check the quotation marks in the search.");
    if (
      /^(OR|AND|NOT)$/i.test(token) ||
      (!token.startsWith('"') &&
        token.includes(":") &&
        (!qualifier.test(token) || token.endsWith(":")))
    )
      fail(
        "Use the project, type and status controls. Unsupported search operator.",
      );
  }
  if (!tokens.some((token) => /^sort:/i.test(token)))
    tokens.push("sort:updated-desc");
  return tokens.join(" ");
}

const pull = `
  isDraft mergeable
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestReviews(first: 10) { nodes { author { login } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

function reviewers(node: Input) {
  const names = new Set<string>();
  for (const entry of nodes(node.reviewRequests, object)) {
    if (entry.requestedReviewer == null) continue;
    const reviewer = object(entry.requestedReviewer);
    if (reviewer.login || reviewer.slug)
      names.add(string(reviewer.login ?? reviewer.slug));
  }
  for (const entry of nodes(node.latestReviews, object)) {
    if (entry.author) names.add(string(object(entry.author).login));
  }
  return [...names];
}

function checks(node: Input) {
  const [last] = nodes(node.commits, object);
  const rollup = last && object(last.commit).statusCheckRollup;
  return rollup == null ? null : string(object(rollup).state);
}

const groupSize = 20;

export async function work(
  ctx: GitHubContext,
  input: Input,
  kind: Kind,
  cursor: string | null,
): Promise<Page<WorkItem>> {
  const { repos, state } = input;
  if (
    !Array.isArray(repos) ||
    !repos.length ||
    repos.length > 256 ||
    repos.some((r) => typeof r !== "string" || !validRepo(r))
  )
    fail("Choose between 1 and 256 project repositories.");
  if (
    state !== "ANY" &&
    state !== "OPEN" &&
    state !== "CLOSED" &&
    !(kind === "pr" && state === "MERGED")
  )
    fail("Invalid state.");
  const query = terms(input.query ?? "");
  const selected = (await requireProjects(ctx, repos)).map(
    (entries) => entries[0].repo,
  );
  // Long selections page through disjoint groups to keep the GitHub query
  // bounded. Never drop a repo qualifier or fall back to a global search.
  const grouped = selected.length > groupSize;
  let start = 0;
  let after = cursor;
  if (grouped && cursor) {
    const match = /^(\d+):(.*)$/.exec(cursor);
    if (!match) fail("Invalid project cursor.");
    start = Number(match[1]);
    if (start >= selected.length || start % groupSize !== 0)
      fail("Invalid project cursor.");
    after = match[2] || null;
  }
  const group = selected.slice(start, start + groupSize);
  const names = new Set(group.map((name) => name.toLowerCase()));
  const type = kind === "pr" ? "PullRequest" : "Issue";
  const filters = [...group.map((name) => "repo:" + name), "is:" + kind];
  if (state !== "ANY") filters.push("is:" + state.toLowerCase());
  if (kind === "pr" && state === "CLOSED") filters.push("is:unmerged");
  filters.push(query);
  const data = await graphql(
    ctx,
    `query Work($query: String!, $after: String) {
    infViewer: viewer { id }
    search(type: ISSUE, query: $query, first: 25, after: $after) {
      nodes { __typename ... on ${type} {
        repository { nameWithOwner }
        ${preview}
        ${kind === "pr" ? pull : ""}
      } }
      ${forward}
    }
  }`,
    { query: filters.join(" "), after },
  );
  const result = page(data.search, after, (node) => {
    if (node.__typename !== type) malformed();
    const repo = string(object(node.repository).nameWithOwner);
    if (!names.has(repo.toLowerCase()))
      fail(
        "GitHub returned an unrelated repository. Refresh your projects.",
        "github_project",
      );
    return {
      ...summary(node, kind),
      repo,
      reviewers: kind === "pr" ? reviewers(node) : [],
      checks: kind === "pr" ? checks(node) : null,
      mergeable: kind === "pr" ? string(node.mergeable) : null,
      draft: kind === "pr" && flag(node.isDraft),
    };
  });
  const rows = new Map(result.nodes.map((row) => [row.id, row]));
  const next = result.next
    ? grouped
      ? `${start}:${result.next}`
      : result.next
    : start + groupSize < selected.length
      ? `${start + groupSize}:`
      : null;
  return { nodes: [...rows.values()], next };
}
