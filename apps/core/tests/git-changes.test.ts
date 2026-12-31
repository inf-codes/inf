import { expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newProfile, start } from "./harness";

const unix = test.skipIf(process.platform === "win32");
const denied = expect.objectContaining({ code: "permission_denied" });

async function fixture() {
  const profile = newProfile();
  const repo = join(profile, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["/usr/bin/git", "-C", repo, ...args], {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString();
  };
  git("init", "--quiet", "--template=");
  const commit = () =>
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "Seed files",
    );
  const core = start(profile);
  async function review(path: string) {
    const { workspace } = await core.plugin("inf.projects", "open", { path });
    const call = (method: string, params = {}) =>
      core.plugin("inf.files", method, {
        workspaceId: workspace.id,
        ...params,
      });
    return {
      branch: () => call("branch"),
      status: () => call("status"),
      diff: async (path: string) =>
        (await call("diff", { path })).diff as string,
    };
  }
  return { profile, repo, git, commit, core, review };
}

unix(
  "Git review includes the index and follows the chat worktree",
  async () => {
    const { profile, repo, git, commit, core, review } = await fixture();
    try {
      const file = "read me.txt";
      await Bun.write(join(repo, file), "Original\n");
      git("add", "--", file);
      const main = await review(repo);
      expect(await main.diff(file)).toContain("+Original\n");
      commit();
      const linked = join(profile, "linked");
      git("worktree", "add", "-b", "feature/chat", linked, "HEAD");
      const other = await review(linked);
      expect(await other.branch()).toEqual({ branch: "feature/chat" });
      await Bun.write(join(linked, file), "Other branch\n");
      await Bun.write(join(repo, file), "Staged\n");
      git("add", "--", file);
      expect(await main.status()).toEqual([{ path: file, status: "M " }]);
      expect(await main.diff(file)).toContain("-Original\n+Staged\n");
      await Bun.write(join(repo, file), "Final\n");
      expect(await main.status()).toEqual([{ path: file, status: "MM" }]);
      expect(await main.diff(file)).toContain("-Original\n+Final\n");
      await Bun.write(join(repo, file), "Original\n");
      expect(await main.diff(file)).toContain("-Staged\n+Original\n");
      expect(await other.diff(file)).toContain("-Original\n+Other branch\n");
      expect(await other.status()).toEqual([{ path: file, status: " M" }]);
      const extra = "добавлен.md";
      await Bun.write(join(repo, extra), "Last line");
      const patch = await main.diff(extra);
      expect(patch).toContain(`+++ b/${extra}\n`);
      expect(patch).toContain("+Last line\n\\ No newline at end of file\n");
      expect(git("diff", "--cached", "--name-only")).toBe(`${file}\n`);
    } finally {
      await core.stop();
    }
  },
);

unix(
  "deleted paths and renames preview only the exact allowed file",
  async () => {
    const { repo, profile, git, commit, core, review } = await fixture();
    try {
      const old = "source/name.txt";
      const moved = "dest/name.txt";
      mkdirSync(join(repo, "source"));
      await Bun.write(join(repo, old), "Visible\n");
      await Bun.write(join(repo, "source/.env"), "Hidden\n");
      await Bun.write(join(repo, "source/huge.txt"), "a".repeat(131073));
      symlinkSync("name.txt", join(repo, "source/link"));
      git("add", "--", "source");
      commit();
      const view = await review(repo);
      renameSync(join(repo, "source"), join(repo, "dest"));
      expect(await view.status()).toContainEqual({ path: old, status: " D" });
      expect(await view.diff(old)).toContain("-Visible\n");
      await expect(view.diff("source")).rejects.toEqual(denied);
      await expect(view.diff("source/.env")).rejects.toEqual(denied);
      await expect(view.diff("source/link")).rejects.toEqual(denied);
      await expect(view.diff("source/huge.txt")).rejects.toMatchObject({
        code: "file_limit",
      });
      git("add", "-A", "--", "source", "dest");
      expect(await view.status()).toContainEqual({ path: old, status: "D " });
      expect(await view.status()).toContainEqual({ path: moved, status: "A " });
      expect(await view.diff(old)).toContain("-Visible\n");
      expect(await view.diff(moved)).toContain("+Visible\n");
      await expect(view.diff("missing")).rejects.toEqual(denied);
      symlinkSync(profile, join(repo, "source"));
      await expect(view.diff(old)).rejects.toEqual(denied);
      expect(await view.status()).not.toContainEqual({
        path: old,
        status: "D ",
      });
      await Bun.write(join(repo, "binary.dat"), new Uint8Array([0, 3, 2]));
      await expect(view.diff("binary.dat")).rejects.toEqual(denied);
    } finally {
      await core.stop();
    }
  },
);
