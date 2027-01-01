import { expect, test } from "bun:test";
import { plan } from "../auto-official";
import {
  decodeView,
  published,
  readFeed,
  readIndex,
  verifier,
} from "../official-feed";
import { publishPullRequest } from "../publish-official";

const previous = await readFeed(published);
const next = () => ({ ...previous, revision: previous.revision + 1 });

test("production signatures cover index, each view and its server bytes", async () => {
  const verify = await verifier();
  expect(() =>
    readIndex(previous.index.replace("plugins.v1", "plugins.v2"), verify),
  ).toThrow(/signature/i);
  const combined = previous.views.find((v) => v.server);
  if (!combined) throw Error("Expected a combined official plugin");
  const file = JSON.parse(combined.file);
  expect(() =>
    decodeView(JSON.stringify({ ...file, server: file.server + " " }), verify),
  ).toThrow(/pairing/);
  const view = JSON.parse(file.view);
  view.payload += " ";
  expect(() => decodeView(JSON.stringify(view), verify)).toThrow(/signature/i);
});

test("unchanged builds and new signatures do not create duplicate releases", () => {
  const candidate = next();
  candidate.views = candidate.views.map((v) => ({
    ...v,
    file: "a new signature",
  }));
  expect(plan(previous, candidate)).toEqual({
    publish: false,
    changed: [],
    bumps: {},
  });
  expect(() => plan(previous, previous)).toThrow(/stale/i);
});

test("a locale change without a manifest edit advances only its view", () => {
  const candidate = next();
  const view = previous.views.find((v) => v.manifest.id === "inf.settings");
  if (!view) throw Error("Expected the settings interface");
  candidate.views = candidate.views.map((v) =>
    v !== view ? v : { ...v, payload: v.payload + " changed locale" },
  );
  const [major, minor, patch] = view.manifest.version.split(".");
  expect(plan(previous, candidate)).toEqual({
    publish: true,
    changed: ["inf.settings"],
    bumps: { "inf.settings": `${major}.${minor}.${Number(patch) + 1}` },
  });
});

test("server-only code changes, manual versions and host requirements are respected", () => {
  const candidate = next();
  candidate.catalog = {
    ...candidate.catalog,
    servers: structuredClone(candidate.catalog.servers),
  };
  const server = candidate.catalog.servers[0];
  const id = server.manifest.id;
  server.source += "\n";
  expect(Object.keys(plan(previous, candidate).bumps)).toEqual([id]);
  server.manifest.version = "9999.0.0";
  expect(plan(previous, candidate)).toEqual({
    publish: true,
    changed: [id],
    bumps: {},
  });
  server.manifest.binaries = { added: {} };
  expect(() => plan(previous, candidate)).toThrow(/minCoreVersion/);
  candidate.catalog.minimum = {
    ...candidate.catalog.minimum,
    [id]: "9999.0.0",
  };
  expect(plan(previous, candidate).changed).toEqual([id]);
  server.manifest.version = "0.0.0";
  expect(() => plan(previous, candidate)).toThrow(/rollback/i);
  candidate.catalog.servers.shift();
  expect(() => plan(previous, candidate)).toThrow(/missing plugin/i);
});

test("the Freehand toggle retires only on hosts with the server-only provider", () => {
  const transition = (id: string, minimum: string, version: string) => {
    const manifest = { id, version: "0.1.1" };
    const old = {
      ...previous,
      catalog: {
        views: [],
        servers: [],
        required: [],
        minimum: { [id]: "1.3.1" },
      },
      views: [
        {
          manifest: { ...manifest, unified: true },
          backend: manifest,
          payload: "toggle",
          file: "",
          server: "",
        },
      ],
    };
    return plan(old, {
      ...next(),
      catalog: {
        ...old.catalog,
        minimum: { [id]: minimum },
        servers: [{ manifest: { id, version }, source: "" }],
      },
      views: [],
    });
  };
  const id = "inf.provider-freehand";
  expect(transition(id, "1.3.2", "0.2.0").changed).toEqual([id]);
  expect(() => transition(id, "1.3.1", "0.2.0")).toThrow(/incompatible/);
  expect(() => transition(id, "1.3.2", "0.1.2")).toThrow(/incompatible/);
  expect(() => transition("inf.other", "1.3.2", "0.2.0")).toThrow(
    /incompatible/,
  );
});

function github(
  change?: "main" | "files" | "head" | "author" | "diverged",
  existing = false,
) {
  const branch =
    change === "diverged"
      ? "automation/official-plugins-base"
      : "automation/official-plugins";
  const mutations: { path: string; data?: object }[] = [];
  const request = (path: string, method = "GET", data?: object) => {
    if (method !== "GET") mutations.push({ path, data });
    if (path === "git/ref/heads/main")
      return { object: { sha: change === "main" ? "new" : "base" } };
    if (path.startsWith("git/matching-refs/"))
      return existing
        ? [
            {
              ref: "refs/heads/automation/official-plugins",
              object: { sha: "old" },
            },
          ]
        : [];
    if (path === "compare/old...base?per_page=1")
      return {
        merge_base_commit: { sha: change === "diverged" ? "other" : "old" },
      };
    if (path.startsWith("git/refs")) return {};
    if (path === "pulls") return { number: 42 };
    if (path === "pulls/42/files")
      return ["index.json", change === "files" ? "extra.ts" : "body.json"].map(
        (file) => ({
          filename: "plugins-marketplace/official/" + file,
          status: "modified",
        }),
      );
    if (path === "pulls/42")
      return {
        user: {
          login: change === "author" ? "someone" : "github-actions[bot]",
        },
        state: "open",
        mergeable: true,
        base: { ref: "main", sha: "base" },
        head: {
          repo: { full_name: "inf-codes/inf" },
          ref: branch,
          sha: change === "head" ? "other" : "built",
        },
      };
    if (path === "pulls/42/merge" && method === "PUT")
      return { merged: true, sha: "merged" };
    throw Error("Unexpected request " + path);
  };
  return {
    mutations,
    run: () => publishPullRequest("base", "built", 10, "body.json", request),
  };
}
test("a bot PR pins the commit and reuses only a fast-forward branch", async () => {
  for (const existing of [false, true]) {
    const { mutations, run } = github(undefined, existing);
    await run();
    expect(mutations).toEqual([
      existing
        ? {
            path: "git/refs/heads/automation/official-plugins",
            data: { sha: "built", force: false },
          }
        : {
            path: "git/refs",
            data: {
              ref: "refs/heads/automation/official-plugins",
              sha: "built",
            },
          },
      {
        path: "pulls",
        data: expect.objectContaining({
          head: "automation/official-plugins",
          base: "main",
        }),
      },
      { path: "pulls/42/merge", data: { sha: "built", merge_method: "merge" } },
    ]);
  }
});
test("a superseded branch cannot block a subsequent main push", async () => {
  const { mutations, run } = github("diverged", true);
  await run();
  expect(mutations[0]).toEqual({
    path: "git/refs",
    data: { ref: "refs/heads/automation/official-plugins-base", sha: "built" },
  });
  expect(mutations.at(-1)?.path).toBe("pulls/42/merge");
});
test("a stale checkout, unexpected file, different author or changed PR cannot be merged", async () => {
  for (const failure of ["main", "files", "head", "author"] as const) {
    const { mutations, run } = github(failure);
    await expect(run()).rejects.toThrow();
    expect(mutations.some((m) => m.path.endsWith("/merge"))).toBeFalse();
    if (failure === "main") expect(mutations).toHaveLength(0);
  }
});
