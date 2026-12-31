import { afterEach, expect, test } from "bun:test";
import { linkSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newProfile, root, start } from "./harness";

const active = new Set<ReturnType<typeof start>>();
afterEach(async () => {
  for (const core of active) await core.stop();
  active.clear();
});

function git(repo: string, ...args: string[]) {
  const result = Bun.spawnSync(["/usr/bin/git", "-C", repo, ...args], {
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  if (result.exitCode !== 0) throw Error(result.stderr.toString());
}

async function fixture(permissions?: string[]) {
  const profile = newProfile();
  const repo = join(profile, "sample");
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--template=");
  const file = join(repo, "note.txt");
  await Bun.write(file, "Before\n");
  git(repo, "add", "--", "note.txt");
  const entries = [];
  for (const id of ["projects", "files"]) {
    const dist = join(root, "plugins", id, "dist");
    const manifest = await Bun.file(join(dist, "plugin.json")).json();
    if (id === "files" && permissions) manifest.permissions = permissions;
    entries.push({
      manifest,
      source: await Bun.file(join(dist, "server.js")).text(),
    });
  }
  const catalog = join(profile, "catalog.json");
  await Bun.write(catalog, JSON.stringify(entries));
  const core = start(profile, catalog);
  active.add(core);
  const { workspace } = await core.plugin("inf.projects", "open", {
    path: repo,
  });
  const run = (method: string, params: object = {}) =>
    core.plugin("inf.files", method, { workspaceId: workspace.id, ...params });
  return { core, repo, profile, run, file };
}

const unixTest = process.platform === "win32" ? test.skip : test;
const error = (code: string) => expect.objectContaining({ code });

unixTest(
  "branch follows the selected worktree, including unborn and detached HEAD",
  async () => {
    const { run, core, repo, profile } = await fixture();
    git(repo, "symbolic-ref", "HEAD", "refs/heads/main");
    expect(await run("branch")).toEqual({ branch: "main" });
    git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "Initial fixture",
    );
    for (const [name, branch] of [
      ["linked", "feature/chat"],
      ["detached", null],
    ] as const) {
      const path = join(profile, name);
      git(
        repo,
        "worktree",
        "add",
        "--no-checkout",
        ...(branch ? ["-b", branch] : ["--detach"]),
        path,
        "HEAD",
      );
      const { chat } = await core.plugin("inf.projects", "open", { path });
      expect(await run("branch", { workspaceId: chat.workspaceId })).toEqual({
        branch,
      });
    }
    expect(await run("branch")).toEqual({ branch: "main" });
    await expect(run("branch", { path: repo })).rejects.toEqual(
      error("invalid_params"),
    );
  },
);

unixTest(
  "list, read, compare-and-write and Git changes are scoped to a synthetic workspace",
  async () => {
    const { run, core, file, repo } = await fixture();
    mkdirSync(join(repo, "src"));
    await Bun.write(join(repo, "src/new.txt"), "One\nTwo\n");
    expect(await run("list")).toEqual([
      { name: "src", path: "src", kind: "directory" },
      { name: "note.txt", path: "note.txt", kind: "file" },
    ]);
    expect(await run("list", { path: "src" })).toEqual([
      { name: "new.txt", path: "src/new.txt", kind: "file" },
    ]);
    const path = "note.txt";
    const first = await run("read", { path });
    expect(first).toEqual({
      path,
      content: "Before\n",
      revision: new Bun.CryptoHasher("sha256").update("Before\n").digest("hex"),
    });
    const { cursor } = await core.call("state.snapshot");
    const saved = await run("write", {
      path,
      content: "After\n",
      expectedRevision: first.revision,
    });
    expect(saved.content).toBe("After\n");
    expect(saved.revision).not.toBe(first.revision);
    const events = await core.call("events.list", { after: cursor });
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("workspace.file.changed");
    expect(events[0].data).not.toHaveProperty("content");
    await expect(
      run("write", {
        path,
        content: "Conflict",
        expectedRevision: first.revision,
      }),
    ).rejects.toEqual(error("revision_conflict"));
    expect(await Bun.file(file).text()).toBe("After\n");
    const status = await run("status");
    expect(status).toEqual([
      { path, status: "AM" },
      { path: "src/new.txt", status: "??" },
    ]);
    expect((await run("diff", { path })).diff).toContain("-Before\n+After");
    expect((await run("diff", { path: "src/new.txt" })).diff).toContain(
      "+One\n+Two",
    );
    await Bun.write(file, "Outside edit\n");
    await expect(
      run("write", { path, content: "", expectedRevision: saved.revision }),
    ).rejects.toEqual(error("revision_conflict"));
    const current = await run("read", { path });
    expect(
      (
        await run("write", {
          path,
          content: "",
          expectedRevision: current.revision,
        })
      ).content,
    ).toBe("");
    expect(await Bun.file(file).exists()).toBe(true);
  },
);

unixTest(
  "traversal, dotfiles, secret names, links, binary data and extra options are refused",
  async () => {
    const { run, repo, profile } = await fixture();
    const privateFile = join(profile, "private.txt");
    await Bun.write(privateFile, "private");
    symlinkSync(privateFile, join(repo, "linked"));
    symlinkSync(profile, join(repo, "outside"));
    linkSync(privateFile, join(repo, "hardlink"));
    for (const name of [
      "credentials.json",
      ".env.production",
      "id_rsa",
      "host.pem",
      "mesh.json",
      "secrets.yaml",
    ])
      await Bun.write(join(repo, name), "private");
    for (const path of [
      "../private.txt",
      privateFile,
      ".git/config",
      ".env.production",
      "mesh.json",
      "id_rsa",
      "host.pem",
      "secrets.yaml",
      "credentials.json",
      "linked",
      "hardlink",
      "outside/private.txt",
      "--output=x",
      "a/../note.txt",
      ":(glob)*",
    ]) {
      await expect(run("read", { path })).rejects.toEqual(
        error("permission_denied"),
      );
      await expect(
        run("write", { path, expectedRevision: "0", content: "changed" }),
      ).rejects.toEqual(error("permission_denied"));
    }
    await expect(run("list", { path: "outside" })).rejects.toEqual(
      error("permission_denied"),
    );
    await expect(run("diff", { path: "linked" })).rejects.toEqual(
      error("permission_denied"),
    );
    await expect(run("status", { options: ["--ignored"] })).rejects.toEqual(
      error("invalid_params"),
    );
    await expect(run("list", { workspaceId: "missing" })).rejects.toEqual(
      error("not_found"),
    );
    expect(await Bun.file(privateFile).text()).toBe("private");
    expect(await run("list")).toEqual([
      { name: "note.txt", path: "note.txt", kind: "file" },
    ]);
    expect(JSON.stringify(await run("status"))).not.toContain("private");
    await Bun.write(join(repo, "big.txt"), "x".repeat(131073));
    await Bun.write(join(repo, "binary.dat"), new Uint8Array([0, 2]));
    await expect(run("read", { path: "binary.dat" })).rejects.toEqual(
      error("permission_denied"),
    );
    await expect(run("read", { path: "big.txt" })).rejects.toEqual(
      error("file_limit"),
    );
  },
);

unixTest(
  "missing manifest capabilities cannot be bypassed by calling the same TS plugin",
  async () => {
    const { run } = await fixture(["files.read"]);
    const { revision } = await run("read", { path: "note.txt" });
    await expect(
      run("write", {
        path: "note.txt",
        expectedRevision: revision,
        content: "changed",
      }),
    ).rejects.toEqual(error("permission_denied"));
    await expect(run("branch")).rejects.toEqual(error("permission_denied"));
    await expect(run("status")).rejects.toEqual(error("permission_denied"));
  },
);

unixTest(
  "configured Git filters are rejected before branch, status and diff",
  async () => {
    const { run, repo } = await fixture();
    git(repo, "config", "--local", "filter.example.clean", "false");
    await expect(run("branch")).rejects.toEqual(error("permission_denied"));
    await expect(run("status")).rejects.toEqual(error("permission_denied"));
    await expect(run("diff", { path: "note.txt" })).rejects.toEqual(
      error("permission_denied"),
    );
  },
);
