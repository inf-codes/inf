import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, root, start } from "./harness";

const unix = test.skipIf(process.platform === "win32");
const denied = expect.objectContaining({ code: "permission_denied" });
const invalid = expect.objectContaining({ code: "invalid_params" });

async function fixture(permissions = ["git.read"]) {
  const profile = newProfile();
  const repo = join(profile, "repo");
  mkdirSync(repo);
  function run(args: string[], stdin = "") {
    const proc = Bun.spawnSync(["/usr/bin/git", "-C", repo, ...args], {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
      stdin: Buffer.from(stdin),
    });
    if (proc.exitCode) throw Error(proc.stderr.toString());
    return proc.stdout.toString().trimEnd();
  }
  const git = (...args: string[]) => run(args);
  git("init", "--quiet", "--template=", "-b", "main");
  const commit = (subject: string) => {
    git("add", "--", ".");
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  };

  // Exercise the real Git plugin and a second SDK client that forwards raw
  // inputs so even malformed requests reach the Core authorization boundary.
  const entries = (await Bun.file(catalog).json()).filter(
    ({ manifest }: { manifest: { id: string } }) =>
      ["inf.projects", "inf.files"].includes(manifest.id),
  );
  const directory = join(root, "plugins/git");
  const manifest = (await readPlugin(directory)).server;
  entries.push(await buildServer(directory, manifest));
  await Bun.write(
    join(profile, "probe.ts"),
    `import {definePlugin} from "@inf.codes/plugin-sdk/server";
     export default definePlugin(ctx => {
       for (const name of ["history", "status", "diff", "origin"])
         ctx.rpc.handle(name, p => ctx.git[name](p));
     });`,
  );
  entries.push(
    await buildServer(profile, {
      id: "fixture.review",
      version: "1.0.0",
      entries: { server: "probe.ts" },
      methods: ["history", "status", "diff", "origin"],
      permissions,
    }),
  );
  const plugins = join(profile, "plugins.json");
  await Bun.write(plugins, JSON.stringify(entries));
  const core = start(profile, plugins);
  const { workspace } = await core.plugin("inf.projects", "open", {
    path: repo,
  });
  const call =
    (plugin: string) =>
    (method: string, params = {}) =>
      core.plugin(plugin, method, { workspaceId: workspace.id, ...params });
  return {
    core,
    repo,
    git,
    run,
    commit,
    ui: call("inf.git"),
    sdk: call("fixture.review"),
  };
}

unix(
  "Git origin exposes only a normalized fetch identity to authorized clients",
  async () => {
    const { core, repo, git, commit, sdk } = await fixture();
    try {
      expect(await sdk("origin")).toBeNull();
      const remote = (url: string) => git("config", "remote.origin.url", url);
      for (const url of [
        "git@github.com:Org/My.repo.git",
        "github.com:Org/My.repo",
        "ssh://git@Github.COM:22/Org/My.repo.git",
        "https://user:token@GITHUB.com/Org/My.repo.git/",
      ]) {
        remote(url);
        expect(await sdk("origin")).toEqual({
          host: "github.com",
          path: "Org/My.repo",
        });
      }
      for (const url of [
        "../other",
        "/private/other",
        "file:///Users/example/project.git",
        "C:/users/owner/repo",
        "ext::something",
        "https://user:secret@host.example/owner/repo?access_token=secret",
        "ssh://host.example/../other",
        "git@github.com:foo/bar.git\nhidden",
      ]) {
        remote(url);
        expect(await sdk("origin")).toBeNull();
      }
      remote("https://git.example/group/team/tools.git");
      git(
        "config",
        "--add",
        "remote.origin.url",
        "https://mirror.example/other/repo.git",
      );
      git(
        "config",
        "remote.origin.pushurl",
        "https://push.example/another/repo.git",
      );
      const expected = { host: "git.example", path: "group/team/tools" };
      expect(await sdk("origin")).toEqual(expected);
      await expect(sdk("origin", { path: repo })).rejects.toEqual(invalid);
      await expect(sdk("origin", { remote: "fork" })).rejects.toEqual(invalid);
      await expect(
        sdk("origin", { workspaceId: "unknown" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await Bun.write(join(repo, "readme"), "fixture");
      commit("Fixture");
      const path = join(repo, "..", "linked");
      git("worktree", "add", "--detach", path, "HEAD");
      const { workspace } = await core.plugin("inf.projects", "open", { path });
      expect(await sdk("origin", { workspaceId: workspace.id })).toEqual(
        expected,
      );
      git("config", "include.path", join(repo, "other"));
      await expect(sdk("origin")).rejects.toEqual(denied);
    } finally {
      await core.stop();
    }
  },
);

unix("Git origin requires git.read even with file access", async () => {
  const { core, sdk } = await fixture(["files.read"]);
  try {
    await expect(sdk("origin")).rejects.toEqual(denied);
  } finally {
    await core.stop();
  }
});

unix(
  "Git history handles unborn HEAD and root commits with restricted paths",
  async () => {
    const { core, repo, commit, ui, sdk } = await fixture();
    try {
      expect(await ui("history")).toEqual({ commits: [], branches: [] });
      await expect(sdk("status", { commit: "a".repeat(40) })).rejects.toEqual(
        denied,
      );
      mkdirSync(join(repo, "src"));
      const path = "src/café file.txt";
      await Bun.write(join(repo, path), "first\nsecond\n");
      await Bun.write(join(repo, "src/.env"), "private payload\n");
      await Bun.write(join(repo, "credentials.json"), "private payload\n");
      symlinkSync("credentials.json", join(repo, "link"));
      const rootId = commit("Initial files");
      expect(await ui("history")).toEqual({
        commits: [{ id: rootId, subject: "Initial files" }],
        branches: ["main"],
      });
      const target = { commit: rootId };
      expect((await ui("status", target)).files).toEqual([
        { path, status: "A", additions: 2, deletions: 0 },
      ]);
      await Bun.write(join(repo, path), "working tree only\n");
      const patch = await ui("diff", { ...target, path });
      expect(patch.diff).toContain("+first\n+second\n");
      expect(patch.diff).not.toContain("working tree only");
      for (const hidden of [
        "src",
        "src/.env",
        "credentials.json",
        "link",
        "../outside",
        ":(glob)*",
      ]) {
        await expect(sdk("diff", { ...target, path: hidden })).rejects.toEqual(
          denied,
        );
      }
      await Bun.write(join(repo, "pending.txt"), "working tree only\n");
      expect((await ui("diff", { ...target, path: "pending.txt" })).diff).toBe(
        "",
      );
    } finally {
      await core.stop();
    }
  },
);

unix(
  "Git compares from the branch merge base, and merge commits against their first parent",
  async () => {
    const { core, repo, git, run, commit, ui, sdk } = await fixture();
    try {
      await Bun.write(join(repo, "seed.txt"), "seed\n");
      const seed = commit("Seed");
      const blob = run(["hash-object", "-w", "--stdin"], "branch only\n");
      const tree = run(
        ["mktree"],
        `${git("ls-tree", seed)}\n100644 blob ${blob}\tside.txt\n`,
      );
      const topic = git("commit-tree", tree, "-p", seed, "-m", "Unmerged work");
      git("branch", "feature/topic", topic);
      await Bun.write(join(repo, "seed.txt"), "main\nextra\n");
      commit("On main");
      const branch = { base: "feature/topic" };
      const history = await ui("history");
      expect(history.branches).toEqual(["feature/topic", "main"]);
      expect(JSON.stringify(history)).not.toContain(topic);
      expect(JSON.stringify(history)).not.toContain("Unmerged work");
      // Replacement refs cannot redirect a public commit ID to unmerged content.
      git("update-ref", `refs/replace/${seed}`, topic);
      expect(await ui("history")).toEqual(history);
      expect((await sdk("diff", { commit: seed, path: "side.txt" })).diff).toBe(
        "",
      );
      await expect(sdk("status", { commit: topic })).rejects.toEqual(denied);
      await expect(
        sdk("diff", { commit: topic, path: "side.txt" }),
      ).rejects.toEqual(denied);
      expect((await ui("status", branch)).files).toEqual([
        { path: "seed.txt", status: "M", additions: 2, deletions: 1 },
      ]);
      expect(
        (await ui("diff", { ...branch, path: "seed.txt" })).diff,
      ).toContain("-seed\n+main\n+extra");
      git("merge", "--no-ff", "-qm", "Merge topic", "feature/topic");
      const merge = { commit: git("rev-parse", "HEAD") };
      expect((await ui("status", merge)).files).toEqual([
        { path: "side.txt", status: "A", additions: 1, deletions: 0 },
      ]);
      expect((await ui("diff", { ...merge, path: "side.txt" })).diff).toContain(
        "+branch only",
      );
      for (const bad of [
        { base: "main", ...merge },
        { base: "HEAD" },
        { base: "--stat" },
        { base: "main~1" },
        { commit: seed.slice(0, 8) },
        { commit: "0".repeat(40) },
        { commit: "HEAD" },
      ]) {
        await expect(sdk("status", bad)).rejects.toEqual(denied);
      }
      await expect(sdk("history", { commit: seed })).rejects.toEqual(invalid);
      await expect(sdk("status", { stats: "yes" })).rejects.toEqual(invalid);
      await expect(
        sdk("diff", { path: "seed.txt", args: ["--cached"] }),
      ).rejects.toEqual(invalid);
    } finally {
      await core.stop();
    }
  },
);

unix(
  "Git refuses reachable commits older than its history window",
  async () => {
    const { core, repo, git, commit, ui, sdk } = await fixture();
    try {
      await Bun.write(join(repo, "old.txt"), "outside the window\n");
      const first = commit("Oldest entry");
      const tree = git("rev-parse", "HEAD^{tree}");
      let tip = first;
      for (let i = 0; i < 100; i++)
        tip = git("commit-tree", tree, "-p", tip, "-m", `Number ${i + 1}`);
      git("branch", "long-history", tip);
      git("symbolic-ref", "HEAD", "refs/heads/long-history");
      const { commits } = await ui("history");
      expect(commits).toHaveLength(100);
      expect(commits[0].id).toBe(tip);
      expect(commits.at(-1).subject).toBe("Number 1");
      await expect(sdk("status", { commit: first })).rejects.toEqual(denied);
      await expect(
        sdk("diff", { commit: first, path: "old.txt" }),
      ).rejects.toEqual(denied);
    } finally {
      await core.stop();
    }
  },
  15000,
);

unix(
  "opt-in working counts follow the patch including the index, untracked text and binary exclusions",
  async () => {
    const { core, repo, git, commit, ui, sdk } = await fixture();
    try {
      const path = "note.txt";
      const note = join(repo, path);
      await Bun.write(note, "seed\n");
      git("add", "--", path);
      expect(await sdk("status")).toEqual([{ path, status: "A " }]);
      expect(await sdk("status", { stats: true })).toEqual([
        { path, status: "A ", additions: 1, deletions: 0 },
      ]);
      await Bun.write(note, new Uint8Array([0, 7]));
      expect(await sdk("status", { stats: true })).toEqual([
        { path, status: "AM" },
      ]);
      await Bun.write(note, "seed\n");
      commit("Seed");
      await Bun.write(note, "staged\ntwo\n");
      git("add", "--", path);
      await Bun.write(note, "new\nthree\nlines\n");
      await Bun.write(join(repo, "fresh.txt"), "one\ntwo");
      await Bun.write(join(repo, "image.dat"), new Uint8Array([0, 2]));
      await Bun.write(join(repo, ".env"), "must stay private");
      expect((await ui("status")).files).toEqual([
        { path: "fresh.txt", status: "??", additions: 2, deletions: 0 },
        { path: "image.dat", status: "??" },
        { path, status: "MM", additions: 3, deletions: 1 },
      ]);
      await Bun.write(note, "seed\n");
      expect(await sdk("status", { stats: true })).toContainEqual({
        path,
        status: "MM",
        additions: 1,
        deletions: 2,
      });
      expect(git("diff", "--cached", "--name-only")).toBe(path);
    } finally {
      await core.stop();
    }
  },
);
