import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { productionCatalog, start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test.skipIf(process.platform === "win32")(
  "pinned and ordinary chats share one visible worktree branch and keep the path when unavailable",
  async () => {
    const { home, browser, connect, errors } = await desktopHarness();
    const core = start(undefined, productionCatalog);
    const page = browser.pages()[0];
    const repo = join(realpathSync(home), "Orbit");
    const git = (cwd: string, ...args: string[]) => {
      const result = Bun.spawnSync(["/usr/bin/git", ...args], {
        cwd,
        env: {
          PATH: "/usr/bin:/bin",
          HOME: home,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
      if (result.exitCode) throw Error(result.stderr.toString());
    };
    try {
      git(home, "init", "--template=", "-b", "main", repo);
      git(
        repo,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Fixture",
      );
      const { project } = await core.plugin("inf.projects", "open", {
        path: repo,
        title: "Main checkout",
      });
      const tree = await core.plugin("inf.projects", "createWorktree", {
        projectId: project.id,
        slug: "demo",
      });
      const addChat = (title: string) =>
        core.plugin("inf.projects", "chat", { workspaceId: tree.id, title });
      const first = await addChat("Pinned task");
      await core.conversation("update", {
        chatId: first.id,
        expectedRevision: first.revision,
        pinned: true,
      });
      await addChat("Another task");
      const reads: string[] = [];
      let legacy = false;
      await page.addInitScript(() => {
        localStorage.setItem("inf.workbench.sidebar-width", "224");
      });
      await connect(page, async (method, params) => {
        const rpc = params as {
          plugin: string;
          method: string;
          params: { workspaceId: string };
        };
        if (
          method === "plugin.call" &&
          rpc.plugin === "inf.files" &&
          rpc.method === "branch"
        ) {
          reads.push(rpc.params.workspaceId);
          if (legacy) throw Error("Branch is unavailable");
        }
        const result = await core.call(method, params);
        if (legacy && method === "state.snapshot")
          for (const workspace of result.workspaces)
            workspace.isWorktree = undefined;
        return result;
      });
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const badge = (name: string) =>
        button(name).locator("[data-chat-worktree]");
      const refocus = () =>
        page.evaluate(() => {
          window.dispatchEvent(new Event("focus"));
        });
      const pinned = badge("Pinned task");
      const regular = badge("Another task");
      await button("Main checkout").waitFor();
      expect(await badge("Main checkout").count()).toBe(0);
      for (const row of [pinned, regular]) {
        expect(await row.innerText()).toBe(basename(tree.path));
        await row.locator('[aria-hidden="true"]').waitFor();
        expect(
          await row.evaluate((element) => {
            const meta = element.parentElement;
            return !!meta && meta.scrollWidth <= meta.clientWidth;
          }),
        ).toBe(true);
      }
      await pinned.hover();
      const tooltip = page.getByRole("tooltip");
      await tooltip.filter({ hasText: "inf/demo" }).waitFor();
      expect(await tooltip.innerText()).toContain(tree.path);
      expect(reads).toEqual([tree.id]);
      if (process.env.INF_UI_EVIDENCE) {
        await page.screenshot({
          path: join(home, "chat-worktrees.png"),
          animations: "disabled",
        });
        console.log("Worktree screenshot", home);
      }
      git(tree.path, "branch", "-m", "inf/renamed");
      await refocus();
      await tooltip.filter({ hasText: "inf/renamed" }).waitFor();
      expect(reads).toEqual([tree.id, tree.id]);
      await button("Actions for Another task").click();
      const menu = page.getByRole("menu");
      await menu.getByText(/inf\/renamed/).waitFor();
      expect(await menu.innerText()).toContain(tree.path);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      // Older nodes may lack both the flag and the branch RPC.
      legacy = true;
      await page.reload();
      await regular.hover();
      await tooltip.waitFor();
      expect(await tooltip.innerText()).toContain(tree.path);
      expect(await tooltip.innerText()).not.toContain("inf/renamed");
      expect(await badge("Main checkout").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30_000,
);
