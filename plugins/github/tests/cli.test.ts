import { afterEach, beforeEach, expect, test } from "bun:test";
import manifest from "../plugin.json";
import github from "../server";

const host = globalThis as {
  __infCall?: (method: string, raw: string) => string;
};
const saved = host.__infCall;
const viewer = { id: "U_1", login: "jan" };
const revision = "gh:U_1";
const repo = { nameWithOwner: "org/code", item: { id: "I_1", number: 7 } };
const comment = {
  revision,
  repo: repo.nameWithOwner,
  kind: "issue",
  number: 7,
  itemId: repo.item.id,
  body: '--hostname "other.test" @- {query} 🔥',
};
const calls: string[] = [];
const requests: { query: string; variables: object }[] = [];
const responses: unknown[] = [];
let configured = false;

beforeEach(() => {
  configured = false;
  calls.length = requests.length = responses.length = 0;
  host.__infCall = (method, raw) => {
    const params = JSON.parse(raw);
    const ok = (value: unknown) => JSON.stringify({ ok: true, value });
    if (method === "secrets.status") {
      expect(params).toEqual({ set: "github", key: "token" });
      return ok({ configured, revision: 1 });
    }
    if (method === "projects.list")
      return ok([{ id: "p", name: "Code", path: "/checkout" }]);
    if (method === "workspaces.list")
      return ok([{ id: "w", projectId: "p", path: "/checkout" }]);
    if (method === "git.origin")
      return ok({ host: "github.com", path: repo.nameWithOwner });
    calls.push(method);
    switch (method) {
      case "http.request":
        expect(params.endpoint).toBe("graphql");
        return ok({ status: 200, body: { data: { viewer } } });
      case "process.spawn":
        expect(params).toEqual({ binary: "gh", operation: "graphql" });
        return ok({ id: "cli", cwd: "/profile" });
      case "process.write":
        expect(params.id).toBe("cli");
        expect(Object.keys(params.message).sort()).toEqual([
          "query",
          "variables",
        ]);
        requests.push(params.message);
        return ok(null);
      case "process.closeInput":
      case "process.stop":
        expect(params).toEqual({ id: "cli" });
        return ok(null);
      case "process.read": {
        expect(params).toEqual({ id: "cli" });
        const response = responses.shift();
        if (response === undefined)
          return JSON.stringify({
            ok: false,
            error: { code: "process_closed", message: "private details" },
          });
        return ok(response);
      }
      default:
        throw Error(`Unexpected call: ${method}`);
    }
  };
});
afterEach(() => {
  host.__infCall = saved;
});

test("gh uses one fixed GraphQL command with a local account and JSON frames", () => {
  expect(manifest.permissions).toContain("process.run:gh/graphql");
  expect(manifest.binaries).toEqual({
    gh: {
      source: "installed",
      autoDiscover: true,
      operations: {
        graphql: {
          args: [
            "api",
            "--hostname",
            "github.com",
            "--method",
            "POST",
            "graphql",
            "--input",
            "-",
            "--jq",
            ".",
          ],
          mode: "stdio",
          timeoutMs: 10000,
        },
      },
    },
  });
});

test("uses the CLI account automatically and verifies the viewer on each read", async () => {
  responses.push(
    { data: { viewer } },
    {
      data: {
        infViewer: { id: viewer.id },
        search: { nodes: [], pageInfo: { more: false, cursor: null } },
      },
    },
  );
  expect(await github("status", {})).toEqual({
    configured: true,
    revision,
    tokenRevision: 1,
  });
  expect(
    await github("work", {
      revision,
      repos: [repo.nameWithOwner],
      kind: "pr",
      state: "OPEN",
      query: "",
    }),
  ).toEqual({
    nodes: [],
    next: null,
  });
  const sequence = [
    "process.spawn",
    "process.write",
    "process.closeInput",
    "process.read",
    "process.stop",
  ];
  expect(calls).toEqual([...sequence, ...sequence]);
  expect(requests[0].query).toContain("query Viewer");
  expect(requests[1].query).toContain("infViewer: viewer { id }");
  expect(requests[1].variables).toEqual({
    query: "repo:org/code is:pr is:open sort:updated-desc",
    after: null,
  });
});

test("checks active account and canonical target before a single CLI mutation", async () => {
  responses.push(
    { data: { infViewer: viewer, repository: repo } },
    { data: { addComment: { commentEdge: { node: { id: "C_1" } } } } },
  );
  expect(await github("comment", comment)).toEqual({ id: "C_1" });
  expect(requests).toHaveLength(2);
  expect(requests[0].query).toContain("infViewer: viewer { id }");
  expect(requests[1].query).toStartWith("mutation Comment");
  expect(requests[1].query).not.toContain(comment.body);
  expect(requests[1].variables).toEqual({
    input: { subjectId: "I_1", body: comment.body },
  });
});

test("stale CLI account or switching to a saved token blocks writes", async () => {
  responses.push({ data: { infViewer: { id: "U_2" }, repository: repo } });
  await expect(github("comment", comment)).rejects.toMatchObject({
    code: "github_auth",
  });
  configured = true;
  expect(await github("status", {})).toEqual({ configured: true, revision: 1 });
  await expect(github("comment", comment)).rejects.toMatchObject({
    code: "github_auth",
  });
  configured = false;
  await expect(
    github("comment", { ...comment, revision: 1 }),
  ).rejects.toMatchObject({ code: "github_auth" });
  expect(requests).toHaveLength(1);
  expect(requests[0].query).toStartWith("query Item");
});

test("no retry or fallback after an ambiguous CLI write, errors are sanitized", async () => {
  responses.push({ data: { infViewer: viewer, repository: repo } });
  await expect(github("comment", comment)).rejects.toMatchObject({
    code: "github_cli",
    message: expect.not.stringContaining("private details"),
  });
  expect(requests.filter((r) => r.query.startsWith("mutation"))).toHaveLength(
    1,
  );
  expect(calls).not.toContain("http.request");
  expect(calls.at(-1)).toBe("process.stop");
});

test("a missing login or malformed CLI result never exposes diagnostics", async () => {
  responses.push({ errors: [{ message: "private details" }] }, { data: {} });
  for (let i = 0; i < 3; i++)
    expect(await github("status", {})).toEqual({
      configured: false,
      revision: 1,
    });
  await expect(
    github("work", { revision, args: ["auth", "token"] }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  expect(requests).toHaveLength(3);
  expect(calls).not.toContain("http.request");
});
