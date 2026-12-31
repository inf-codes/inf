import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test.skipIf(process.platform === "win32")(
  "files browse an isolated workspace, preserve conflicting drafts and show working tree diffs",
  async () => {
    const { home, browser, connect, errors } = await desktopHarness();
    const core = start();
    try {
      const repo = join(home, "sample");
      mkdirSync(join(repo, "src"), { recursive: true });
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(["/usr/bin/git", "-C", repo, ...args], {
          env: {
            PATH: "/usr/bin:/bin",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
          },
        });
        if (result.exitCode) throw Error(result.stderr.toString());
      };
      git("init", "--quiet", "--template=");
      const path = join(repo, "src", "note.txt");
      const windows = join(repo, "src", "windows.txt");
      await Bun.write(path, "Original\n");
      await Bun.write(windows, "First\r\nSecond\r\n");
      git("add", "--", "src/note.txt");
      await Bun.write(
        join(repo, "example.txt"),
        "<strong>Untracked</strong>\n",
      );
      await core.plugin("inf.projects", "open", { path: repo });
      const page = browser.pages()[0];
      await connect(page, core.call);
      const shot = (name: string) =>
        process.env.INF_UI_EVIDENCE &&
        page.screenshot({
          path: join(home, `${name}.png`),
          animations: "disabled",
        });
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button("Files").click();
      await button("src").click();
      await button("note.txt").click();
      const modal = page.getByRole("dialog", { name: "Edit · src/note.txt" });
      const editor = modal.getByLabel("File content");
      expect(await editor.inputValue()).toBe("Original\n");
      await editor.fill("Unsaved text");
      await button("Close").click();
      await button("Keep editing").click();
      expect(await editor.inputValue()).toBe("Unsaved text");
      await Bun.write(path, "External edit\n");
      await button("Save").click();
      await modal.getByRole("alert").waitFor();
      expect(await editor.inputValue()).toBe("Unsaved text");
      expect(await Bun.file(path).text()).toBe("External edit\n");
      await shot("files-conflict");
      await button("Reload").click();
      await button("Discard and reload").click();
      expect(await editor.inputValue()).toBe("External edit\n");
      await editor.fill("From workbench\n");
      await button("Save").click();
      await modal.getByText("Saved", { exact: true }).waitFor();
      expect(await Bun.file(path).text()).toBe("From workbench\n");
      await button("Close").click();
      await button("windows.txt").click();
      const windowsEditor = page.getByLabel("File content");
      expect(await windowsEditor.inputValue()).toBe("First\nSecond\n");
      expect(await button("Save").isDisabled()).toBe(true);
      await windowsEditor.fill("One\nTwo\n");
      await windowsEditor.press("ControlOrMeta+s");
      await page.getByText("Saved", { exact: true }).waitFor();
      expect(await Bun.file(windows).text()).toBe("One\r\nTwo\r\n");
      await button("Close").click();
      await button("Parent directory").click();
      await button("src").waitFor();
      await button("Changes").click();
      await button("Diff src/note.txt").click();
      const diff = page.getByRole("dialog", { name: "Diff · src/note.txt" });
      expect(await diff.locator("pre").textContent()).toContain(
        "-Original\n+From workbench\n",
      );
      await shot("files-diff");
      await button("Close").click();
      await page.setViewportSize({ width: 390, height: 844 });
      await button("Diff example.txt").click();
      const mobile = page.getByRole("dialog", { name: "Diff · example.txt" });
      expect(await mobile.locator("pre").textContent()).toContain(
        "+<strong>Untracked</strong>",
      );
      expect(await mobile.locator("strong").count()).toBe(0);
      expect(
        await mobile.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await shot("files-mobile");
      await button("Close").click();
      expect(errors).toEqual([]);
      if (process.env.INF_UI_EVIDENCE)
        console.log("File browser screenshots", home);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);
