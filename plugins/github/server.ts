import {
  definePlugin,
  type Input,
  integer,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  backward,
  choice,
  detail,
  fail,
  file,
  forward,
  type GitHubContext,
  graphql,
  idOf,
  inRepo,
  item,
  note,
  object,
  page,
  preview,
  repoFields,
  repository,
  session,
  status,
  summary,
} from "./graphql.ts";
import { launch, targets } from "./launch.ts";
import { type Field, type Kind, type Reference, validRepo } from "./model.ts";
import { projects, requireProjects } from "./projects.ts";
import { work } from "./work.ts";

function repoName(input: Input) {
  const name = text(input, "repo");
  if (!validRepo(name)) fail("Enter a repository as owner/name.");
  return name;
}

function kindOf(input: Input): Kind {
  if (input.kind !== "issue" && input.kind !== "pr")
    fail("Invalid GitHub item type.");
  return input.kind;
}

function ref(input: Input): Reference {
  const number = integer(input, "number");
  if (number < 1 || number > 2147483647) fail("Invalid item number.");
  return { repo: repoName(input), number, kind: kindOf(input) };
}

function cursor(input: Input) {
  if (input.after == null) return null;
  const after = text(input, "after");
  if (after.length > 1024) fail("Invalid cursor.");
  return after;
}

function field(input: Input): Field {
  if (input.field !== "assignees" && input.field !== "labels")
    fail("Choose labels or assignees.");
  return input.field;
}

function body(input: Input) {
  const value = input.body;
  if (
    typeof value !== "string" ||
    value.length > 14000 ||
    /\p{Cc}/u.test(value.replace(/[\n\r\t]/g, ""))
  ) {
    fail("Use up to 14,000 characters for the body.");
  }
  return value;
}

async function items(ctx: GitHubContext, input: Input) {
  const kind = kindOf(input);
  const after = cursor(input);
  const state = input.state;
  if (
    state !== "OPEN" &&
    state !== "CLOSED" &&
    !(kind === "pr" && state === "MERGED")
  )
    fail("Invalid state.");
  const [type, field] =
    kind === "issue"
      ? ["IssueState", "issues"]
      : ["PullRequestState", "pullRequests"];
  const repo = await inRepo(
    ctx,
    repoName(input),
    `query Items($owner: String!, $name: String!, $after: String, $state: ${type}!) {
    infViewer: viewer { id }
    repository(owner: $owner, name: $name) {
      ${repoFields}
      items: ${field}(first: 25, after: $after, states: [$state], orderBy: {field: UPDATED_AT, direction: DESC}) {
        nodes { ${preview} } ${forward}
      }
    }
  }`,
    { after, state },
  );
  return {
    repository: repository(repo),
    ...page(repo.items, after, (node) => summary(node, kind)),
  };
}

async function choices(ctx: GitHubContext, input: Input) {
  const after = cursor(input);
  const users = field(input) === "assignees";
  const repo = await inRepo(
    ctx,
    repoName(input),
    `query Choices($owner: String!, $name: String!, $after: String) {
    infViewer: viewer { id }
    repository(owner: $owner, name: $name) {
      nameWithOwner options: ${users ? "assignableUsers" : "labels"}(first: 50, after: $after) {
        nodes { id ${users ? "name: login" : "name"} } ${forward}
      }
    }
  }`,
    { after },
  );
  return page(repo.options, after, choice);
}

async function discussion(
  ctx: GitHubContext,
  input: Input,
  section: "reviews" | "comments" | "files",
) {
  const target = ref(input);
  if (section !== "comments" && target.kind !== "pr")
    fail("Choose a pull request.");
  const after = cursor(input);
  if (section === "files") {
    const node = await item(
      ctx,
      target,
      `files(first: 50, after: $after) { nodes { path additions deletions } ${forward} }`,
      after,
    );
    return page(node.files, after, file);
  }
  const node = await item(
    ctx,
    target,
    `${section}(last: 5, before: $after) {
    nodes { id author { login } body createdAt ${section === "reviews" ? "state" : ""} } ${backward}
  }`,
    after,
  );
  const result = page(node[section], after, note);
  result.nodes.reverse();
  return result;
}

async function create(ctx: GitHubContext, input: Input) {
  const title = text(input, "title").trim();
  if (title.length > 256 || /\p{Cc}/u.test(title))
    fail("Enter a title of up to 256 characters on one line.");
  const description = input.body === undefined ? "" : body(input);
  const repo = await inRepo(
    ctx,
    repoName(input),
    `query CreateTarget($owner: String!, $name: String!) {
    infViewer: viewer { id }
    repository(owner: $owner, name: $name) { ${repoFields} }
  }`,
  );
  const info = repository(repo);
  if (!info.issues || info.archived)
    fail("Issues are disabled or this repository is archived.");
  const data = await graphql(
    ctx,
    `mutation Create($input: CreateIssueInput!) {
    createIssue(input: $input) { issue { number } }
  }`,
    { input: { repositoryId: idOf(repo), title, body: description } },
  );
  const issue = object(object(data.createIssue).issue);
  if (
    typeof issue.number !== "number" ||
    !Number.isSafeInteger(issue.number) ||
    issue.number < 1
  ) {
    fail(
      "GitHub did not confirm the new issue. Refresh before trying again.",
      "github_response",
    );
  }
  return { number: issue.number };
}

// Derive the target node from a fresh repository lookup. A stale selection or
// client-supplied node ID must never redirect a write to another issue.
async function targetId(
  ctx: GitHubContext,
  input: Input,
  target: Reference,
  expectedState?: string,
) {
  const current = await item(ctx, target, "state");
  const id = idOf(current);
  if (
    id !== input.itemId ||
    (expectedState && current.state !== expectedState)
  ) {
    fail("This item changed. Refresh and review it again.", "github_stale");
  }
  return id;
}

async function comment(ctx: GitHubContext, input: Input) {
  const message = body(input);
  if (!message.trim()) fail("Enter a comment.");
  const subjectId = await targetId(ctx, input, ref(input));
  const data = await graphql(
    ctx,
    `mutation Comment($input: AddCommentInput!) {
    addComment(input: $input) { commentEdge { node { id } } }
  }`,
    { input: { subjectId, body: message } },
  );
  return { id: idOf(object(object(data.addComment).commentEdge).node) };
}

async function changeState(ctx: GitHubContext, input: Input) {
  const target = ref(input);
  const open = input.state === "OPEN";
  if (!open && input.state !== "CLOSED") fail("Invalid destination state.");
  const id = await targetId(ctx, input, target, open ? "CLOSED" : "OPEN");
  const type = target.kind === "issue" ? "Issue" : "PullRequest";
  const result = target.kind === "issue" ? "issue" : "pullRequest";
  const data = await graphql(
    ctx,
    `mutation State($id: ID!) {
    change: ${open ? "reopen" : "close"}${type}(input: { ${result}Id: $id }) { item: ${result} { id state } }
  }`,
    { id },
  );
  const updated = object(object(data.change).item);
  if (idOf(updated) !== id || updated.state !== input.state)
    fail("GitHub did not confirm the state change.", "github_response");
  return { state: updated.state };
}

async function edit(ctx: GitHubContext, input: Input) {
  const labels = field(input) === "labels";
  const option = text(input, "choiceId");
  if (option.length > 256 || /\s/.test(option)) fail("Invalid selection.");
  if (input.action !== "add" && input.action !== "remove")
    fail("Choose add or remove.");
  const add = input.action === "add";
  const id = await targetId(ctx, input, ref(input));
  const operation = labels
    ? add
      ? "addLabelsToLabelable"
      : "removeLabelsFromLabelable"
    : add
      ? "addAssigneesToAssignable"
      : "removeAssigneesFromAssignable";
  const result = labels ? "labelable" : "assignable";
  const data = await graphql(
    ctx,
    `mutation Edit($id: ID!, $option: ID!) {
    change: ${operation}(input: { ${result}Id: $id, ${labels ? "labelIds" : "assigneeIds"}: [$option] }) {
      item: ${result} { ... on Issue { id } ... on PullRequest { id } }
    }
  }`,
    { id, option },
  );
  if (idOf(object(data.change).item) !== id)
    fail("GitHub did not confirm the change.", "github_response");
  return { ok: true };
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("status", () => status(ctx));
  ctx.rpc.handle("projects", (input) => {
    if (Object.keys(input).some((k) => k !== "revision"))
      fail("Unexpected request field.");
    return projects(ctx);
  });
  function register(
    method: string,
    keys: string,
    handle: (ctx: GitHubContext, input: Input) => unknown,
  ) {
    const allowed = new Set(["revision", ...keys.split(" ")]);
    ctx.rpc.handle(method, async (input) => {
      if (Object.keys(input).some((k) => !allowed.has(k)))
        fail("Unexpected request field.");
      const active = await session(ctx, input.revision);
      if (allowed.has("repo") && method !== "targets" && method !== "launch")
        await requireProjects(active, [repoName(input)]);
      return handle(active, input);
    });
  }
  const read = "repo kind number";
  const write = `${read} itemId`;
  register("work", "repos kind state query after", (ctx, input) =>
    work(ctx, input, kindOf(input), cursor(input)),
  );
  register("items", "repo kind state after", items);
  register("detail", read, (ctx, input) => detail(ctx, ref(input)));
  for (const section of ["comments", "reviews", "files"] as const) {
    register(section, `${read} after`, (ctx, input) =>
      discussion(ctx, input, section),
    );
  }
  register("choices", "repo field after", choices);
  register("create", "repo title body", create);
  register("comment", `${write} body`, comment);
  register("changeState", `${write} state`, changeState);
  register("edit", `${write} field action choiceId`, edit);
  register("targets", "repo", async (ctx, input) => {
    const repo = repoName(input);
    if (
      typeof ctx.revision === "string" &&
      (await status(ctx)).revision !== ctx.revision
    )
      fail("GitHub account changed. Reopen GitHub.", "github_auth");
    return targets(ctx, repo);
  });
  register(
    "launch",
    `${write} workspaceId path providerId updatedAt operationId confirmed allowFullAccess`,
    (ctx, input) => launch(ctx, input, ref(input)),
  );
});
