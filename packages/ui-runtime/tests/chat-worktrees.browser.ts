import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { productionCatalog, start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test.skipIf(process.platform === "win32")(
  "chats and Files share one branch read per visible checkout and keep the worktree path when unavailable",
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
      const { project, workspace } = await core.plugin("inf.projects", "open", {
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
      await expect
        .poll(() => button("Main checkout").getAttribute("aria-description"))
        .toContain("Branch · main");
      expect(await badge("Main checkout").count()).toBe(0);
      for (const name of ["Pinned task", "Another task"]) {
        await button(name)
          .locator("[data-chat-branch]")
          .getByText("inf/demo", { exact: true })
          .waitFor();
      }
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
      expect([...reads].sort()).toEqual([tree.id, workspace.id].sort());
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
      await button("Another task")
        .getByText("inf/renamed", { exact: true })
        .waitFor();
      expect([...reads].sort()).toEqual(
        [tree.id, tree.id, workspace.id, workspace.id].sort(),
      );
      const current = button("Main checkout");
      await current.click();
      const task = button("Another task");
      const actions = button("Actions for Another task");
      const menu = page.getByRole("menu", { name: "Actions for Another task" });
      const checkRow = async () => {
        expect(
          await actions.evaluate((el) => ({
            tabIndex: el.tabIndex,
            width: el.getBoundingClientRect().width,
            position: getComputedStyle(el).position,
            icons: el.querySelectorAll("svg").length,
          })),
        ).toEqual({ tabIndex: -1, width: 1, position: "absolute", icons: 0 });
        expect(
          await task
            .locator("time")
            .evaluate(
              (el) =>
                getComputedStyle(el.parentElement as HTMLElement)
                  .paddingInlineEnd,
            ),
        ).toBe("0px");
      };
      await task.hover();
      await checkRow();
      await task.press("Tab");
      expect(
        await actions.evaluate((el) => el === document.activeElement),
      ).toBe(false);
      await task.press("ContextMenu");
      await menu.waitFor();
      const description = await menu.getAttribute("aria-description");
      expect(description).toContain("inf/renamed");
      expect(description).toContain(tree.path);
      expect(await menu.innerText()).not.toContain(tree.path);
      const dismiss = async () => {
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await expect
          .poll(() => task.evaluate((el) => el === document.activeElement))
          .toBe(true);
        expect(await current.getAttribute("aria-current")).toBe("page");
      };
      await dismiss();
      await checkRow();
      // Assistive technology can activate the offscreen control directly.
      await actions.evaluate((el) => (el as HTMLButtonElement).click());
      await menu.waitFor();
      await dismiss();
      await task.click({ button: "right" });
      await menu.waitFor();
      await dismiss();
      // Older nodes may lack both the flag and the branch RPC.
      legacy = true;
      await page.reload();
      await regular.hover();
      await tooltip.waitFor();
      expect(await tooltip.innerText()).toContain(tree.path);
      expect(await tooltip.innerText()).not.toContain("inf/renamed");
      expect(await badge("Main checkout").count()).toBe(0);
      await page.setViewportSize({ width: 540, height: 840 });
      await button("Chats").click();
      await pinned.hover();
      await tooltip.filter({ hasText: tree.path }).waitFor();
      await expect
        .poll(() =>
          tooltip.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              ),
            );
          }),
        )
        .toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30_000,
);
