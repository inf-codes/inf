import {
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  backward,
  choice,
  detail,
  fail,
  file,
  forward,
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
  string,
  summary,
} from "./graphql.ts";
import { launch, targets } from "./launch.ts";
import { type Field, type Kind, type Reference, validRepo } from "./model.ts";

const secret = { set: "github", key: "token" };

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

async function repositories(ctx: PluginContext, input: Input) {
  const after = cursor(input);
  const data = await graphql(
    ctx,
    `query Repositories($after: String) {
    viewer { login repositories(first: 40, after: $after, orderBy: {field: PUSHED_AT, direction: DESC},
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) {
      nodes { ${repoFields} } ${forward}
    } }
  }`,
    { after },
  );
  const viewer = object(data.viewer);
  return {
    viewer: string(viewer.login),
    ...page(viewer.repositories, after, repository),
  };
}

async function items(ctx: PluginContext, input: Input) {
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

async function choices(ctx: PluginContext, input: Input) {
  const after = cursor(input);
  const users = field(input) === "assignees";
  const repo = await inRepo(
    ctx,
    repoName(input),
    `query Choices($owner: String!, $name: String!, $after: String) {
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
  ctx: PluginContext,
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

async function create(ctx: PluginContext, input: Input) {
  const title = text(input, "title").trim();
  if (title.length > 256 || /\p{Cc}/u.test(title))
    fail("Enter a title of up to 256 characters on one line.");
  const description = input.body === undefined ? "" : body(input);
  const repo = await inRepo(
    ctx,
    repoName(input),
    `query CreateTarget($owner: String!, $name: String!) {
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
  ctx: PluginContext,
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

async function comment(ctx: PluginContext, input: Input) {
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

async function changeState(ctx: PluginContext, input: Input) {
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

async function edit(ctx: PluginContext, input: Input) {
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
  const status = async () => {
    const { configured, revision } = await ctx.secrets.status(secret);
    return { configured, revision };
  };
  ctx.rpc.handle("status", status);
  function register(
    method: string,
    keys: string,
    handle: (ctx: PluginContext, input: Input) => unknown,
  ) {
    const allowed = new Set(["revision", ...keys.split(" ")]);
    ctx.rpc.handle(method, async (input) => {
      if (Object.keys(input).some((k) => !allowed.has(k)))
        fail("Unexpected request field.");
      const token = await status();
      if (!token.configured)
        fail("Set github/token in Settings → Secrets.", "github_auth");
      if (token.revision !== input.revision)
        fail("GitHub credentials changed. Reopen GitHub.", "github_auth");
      return handle(ctx, input);
    });
  }
  const read = "repo kind number";
  const write = `${read} itemId`;
  register("repositories", "after", repositories);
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
  register("targets", "repo", (ctx, input) => targets(ctx, repoName(input)));
  register(
    "launch",
    `${write} workspaceId path providerId updatedAt operationId confirmed`,
    (ctx, input) => launch(ctx, input, ref(input)),
  );
});
