import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test.skipIf(process.platform === "win32")(
  "Files keeps Monaco drafts while Git reviews the chat worktree and adds selected lines to the composer",
  async () => {
    const { home, browser, connect, errors } = await desktopHarness();
    const core = start();
    const page = browser.pages()[0];
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      page.screenshot({
        path: join(home, `${name}.png`),
        animations: "disabled",
      });
    try {
      await core.useEchoFixture();
      const git = (repo: string, ...args: string[]) => {
        const result = Bun.spawnSync(["/usr/bin/git", "-C", repo, ...args], {
          env: {
            PATH: "/usr/bin:/bin",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
          },
        });
        if (result.exitCode) throw Error(result.stderr.toString());
      };
      async function workspace(
        name: string,
        branch: string,
        title: string,
        content: string,
      ) {
        const repo = join(home, name);
        mkdirSync(join(repo, "src"), { recursive: true });
        git(repo, "init", "--quiet", "--template=", "--initial-branch", branch);
        const path = join(repo, "src", "note.txt");
        await Bun.write(path, content);
        git(repo, "add", "--", "src/note.txt");
        const { workspace } = await core.plugin("inf.projects", "open", {
          path: repo,
          title,
        });
        return { repo, path, id: workspace.id };
      }
      const first = await workspace("atlas", "main", "Design notes", "Other\n");
      const { repo, path, id } = await workspace(
        "orbit",
        "feature/editor",
        "Review release notes",
        "Original\n",
      );
      const windows = join(repo, "src", "windows.txt");
      await Bun.write(windows, "First\r\nSecond\r\n");
      await Bun.write(
        join(repo, "nginx", "sites-http.conf"),
        [
          "server {",
          "    listen 80;",
          "    listen [::]:80;",
          "    server_name example.com;",
          "",
          "    location / {",
          "        return 308 https://$host$request_uri;",
          "    }",
          "}",
          "",
        ].join("\n"),
      );
      await Bun.write(
        join(repo, "example.txt"),
        "<strong>Untracked</strong>\n",
      );
      await connect(page, core.call);
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const panel = page.getByRole("complementary", {
        name: "Workspace files",
      });
      const review = page.getByRole("complementary", {
        name: "Git changes",
      });
      const selector = panel.getByLabel("Workspace", { exact: true });
      const open = page.locator("main > header").getByRole("button", {
        name: "Open chat files",
        exact: true,
      });
      const changes = page.locator("main > header").getByRole("button", {
        name: "Open Git changes",
        exact: true,
      });
      await button("Design notes").click();
      expect(await button("Files").count()).toBe(0);
      await open.click();
      await panel.getByText("main", { exact: true }).waitFor();
      expect(await selector.inputValue()).toBe(first.id);
      await button("Close files").click();
      await button("Review release notes").click();
      await expect
        .poll(() => changes.getAttribute("aria-description"))
        .toBe("4 changed files");
      await changes.getByTitle("Lines added and removed").waitFor();
      const summary = button("Review working tree changes");
      await summary.getByText("feature/editor", { exact: true }).waitFor();
      await summary.click();
      await review.getByText("feature/editor", { exact: true }).waitFor();
      const divider = page.getByRole("separator", {
        name: "Resize right panel",
      });
      const original = await review.evaluate((el) => el.clientWidth);
      const handle = await divider.boundingBox();
      if (!handle) throw Error("Missing Git divider");
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 42, y, { steps: 4 });
      await page.mouse.up();
      await expect
        .poll(() => review.evaluate((el) => el.clientWidth))
        .toBe(original + 42);
      await divider.press("ArrowRight");
      await expect
        .poll(() => review.evaluate((el) => el.clientWidth))
        .toBe(original + 30);
      await shot("git-resized");
      const filter = review.getByLabel("Filter changed files");
      await filter.fill("example");
      await button("Diff src/note.txt").waitFor({ state: "hidden" });
      await button("Diff example.txt").waitFor();
      await filter.fill("");
      await button("Diff src/note.txt").waitFor();
      await shot("git-changes");
      await button("Diff example.txt").click();
      await review
        .locator('[data-change="added"]')
        .getByText("<strong>Untracked</strong>", { exact: true })
        .waitFor();
      await review.getByRole("checkbox", { name: "Viewed" }).click();
      await review
        .getByRole("checkbox", { name: "Viewed", checked: true })
        .waitFor();
      const composer = page.getByRole("textbox", {
        name: "Message",
        exact: true,
      });
      await composer.fill("Please review");
      await button("Select line 1").click();
      await button("Add to chat").click();
      expect(await composer.inputValue()).toContain(
        'Please review\n"example.txt"',
      );
      expect(await composer.inputValue()).toContain(
        "+ new:1 | <strong>Untracked</strong>",
      );
      await composer.fill("");
      await button("Close file").click();
      await review.getByText("1 viewed", { exact: true }).waitFor();
      await changes.click();
      await review.waitFor({ state: "hidden" });
      expect(await divider.count()).toBe(0);
      await open.click();
      await panel.getByText("feature/editor", { exact: true }).waitFor();
      expect(await panel.evaluate((el) => el.clientWidth)).toBe(original + 30);
      await divider.press("End");
      await expect
        .poll(() =>
          page.locator("[data-chat-pane]").evaluate((el) => el.clientWidth),
        )
        .toBe(340);
      await divider.press("Enter");
      await expect
        .poll(() => panel.evaluate((el) => el.clientWidth))
        .toBe(original);
      expect(await selector.inputValue()).toBe(id);
      await selector.selectOption(first.id);
      await panel.getByText("main", { exact: true }).waitFor();
      expect(await selector.inputValue()).toBe(first.id);
      // Selecting a folder in Files never redirects Git away from this chat.
      await changes.click();
      await button("Diff example.txt").waitFor();
      await review.getByText("feature/editor", { exact: true }).waitFor();
      await button("Close Git changes").click();
      await open.click();
      await panel.getByText("feature/editor", { exact: true }).waitFor();
      expect(await selector.inputValue()).toBe(id);
      await shot("files-branch");
      await button("nginx").click();
      await button("sites-http.conf").click();
      await panel
        .locator(".monaco-editor .view-lines")
        .getByText("listen", { exact: true })
        .first()
        .waitFor();
      await shot("files-nginx");
      await button("Close file").click();
      await button("Parent directory").click();
      await button("src").click();
      await button("note.txt").click();
      const note = panel.getByRole("region", { name: "Edit · src/note.txt" });
      const lines = panel.locator(".monaco-editor .view-lines");
      async function replace(text: string) {
        await lines.locator(".view-line").first().click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(text);
      }
      await note.getByText("Original", { exact: true }).waitFor();
      await lines.waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
      const chatRight = await page
        .locator("[data-chat-pane]")
        .evaluate((el) => el.getBoundingClientRect().right);
      expect(chatRight).toBeGreaterThan(300);
      expect(
        await panel.evaluate((el) => el.getBoundingClientRect().left),
      ).toBeGreaterThanOrEqual(chatRight - 1);
      await shot("files-monaco");
      await replace("Unsaved text");
      const desktop = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("dialog", { name: "Workspace files" })
        .getByText("Unsaved text", { exact: true })
        .waitFor();
      await page.setViewportSize(desktop ?? { width: 1200, height: 800 });
      await lines.getByText("Unsaved text", { exact: true }).waitFor();
      await changes.click();
      await button("Diff example.txt").click();
      await review.locator('[data-change="added"]').waitFor();
      await button("Close file").click();
      await review.getByRole("tab", { name: "Files" }).click();
      await lines.getByText("Unsaved text", { exact: true }).waitFor();
      await button("Design notes").click();
      await panel.waitFor({ state: "hidden" });
      await open.click();
      await panel.getByText("main", { exact: true }).waitFor();
      expect(await selector.inputValue()).toBe(first.id);
      await button("Review release notes").click();
      await lines.getByText("Unsaved text", { exact: true }).waitFor();
      expect(await selector.inputValue()).toBe(id);
      await button("Close file").click();
      await button("Keep editing").click();
      await lines.getByText("Unsaved text", { exact: true }).waitFor();
      await Bun.write(path, "External edit\n");
      await button("Save").click();
      await note.getByRole("alert").waitFor();
      await lines.getByText("Unsaved text", { exact: true }).waitFor();
      expect(await Bun.file(path).text()).toBe("External edit\n");
      await shot("files-conflict");
      await button("Reload").click();
      await button("Discard and reload").click();
      await lines.getByText("External edit", { exact: true }).waitFor();
      await replace("From workbench\n");
      await button("Save").click();
      await note.getByText("Saved", { exact: true }).waitFor();
      expect(await Bun.file(path).text()).toBe("From workbench\n");
      expect(await Bun.file(first.path).text()).toBe("Other\n");
      await button("Close file").click();
      await button("windows.txt").click();
      await lines.getByText("First", { exact: true }).waitFor();
      await lines.getByText("Second", { exact: true }).waitFor();
      expect(await button("Save").isDisabled()).toBe(true);
      await replace("One\nTwo\n");
      await page.keyboard.press("ControlOrMeta+s");
      await page.getByText("Saved", { exact: true }).waitFor();
      expect(await Bun.file(windows).text()).toBe("One\r\nTwo\r\n");
      await button("Close file").click();
      await button("Parent directory").click();
      await button("src").waitFor();
      await changes.click();
      await button("Diff src/note.txt").click();
      const diff = review.getByRole("region", { name: "Diff · src/note.txt" });
      await diff.locator('[data-change="removed"]').waitFor();
      expect(
        await diff.locator('[data-change="removed"]').textContent(),
      ).toContain("Original");
      expect(
        await diff.locator('[data-change="added"]').textContent(),
      ).toContain("From workbench");
      await shot("files-diff");
      await button("Design notes").click();
      await panel.getByText("main", { exact: true }).waitFor();
      expect(await diff.count()).toBe(0);
      await button("Review release notes").click();
      await diff.locator('[data-change="added"]').waitFor();
      await button("Close file").click();
      await page.setViewportSize({ width: 390, height: 844 });
      await button("Diff example.txt").click();
      const mobile = page
        .getByRole("dialog")
        .getByRole("region", { name: "Diff · example.txt" });
      expect(
        await mobile.locator('[data-change="added"]').textContent(),
      ).toContain("+<strong>Untracked</strong>");
      expect(await mobile.locator("strong").count()).toBe(0);
      expect(
        await mobile.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const sheet = page.getByRole("dialog", { name: "Git changes" });
      await expect
        .poll(() => sheet.boundingBox())
        .toEqual({ x: 0, y: 0, width: 390, height: 844 });
      expect(await divider.getAttribute("aria-valuemax")).toBe("390");
      await divider.press("ArrowRight");
      await expect
        .poll(async () => (await sheet.boundingBox())?.width)
        .toBe(378);
      await divider.press("End");
      await expect
        .poll(async () => (await sheet.boundingBox())?.width)
        .toBe(390);
      await shot("files-mobile");
      await button("Close file").click();
      await button("Close Git changes").click();
      expect(await button("Files").count()).toBe(0);
      await button("More chat actions").click();
      await button("Open chat files").click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Refresh files", exact: true })
        .waitFor();
      expect(errors).toEqual([]);
    } catch (error) {
      if (process.env.INF_UI_EVIDENCE)
        await page
          .screenshot({ path: join(home, "files-error.png") })
          .catch(() => {});
      throw error;
    } finally {
      if (process.env.INF_UI_EVIDENCE)
        console.log("File browser screenshots", home);
      await browser.close();
      await core.stop();
    }
  },
  30000,
);
