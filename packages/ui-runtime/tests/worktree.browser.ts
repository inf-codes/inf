import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { newProfile, start, target } from "../../../apps/core/tests/harness";
import { desktopHarness, startRelay } from "./browser";

test.skipIf(process.platform === "win32")(
  "new chat creates one worktree on the selected computer and carries its unsent draft",
  async () => {
    const { home, browser, connect, errors } = await desktopHarness();
    const relay = startRelay();
    const url = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    const desk = newProfile();
    const laptop = newProfile();
    const provision = Bun.spawnSync([
      join(target, "debug", "inf-relay"),
      "provision",
      url,
      `node:desk=${desk}`,
      `node:laptop=${laptop}`,
    ]);
    const local = start(desk);
    const remote = start(laptop);
    const page = browser.pages()[0];
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      page.screenshot({
        path: join(home, `worktree-${name}.png`),
        animations: "disabled",
      });
    try {
      expect(provision.exitCode).toBe(0);
      // Only the synthetic repository in this test's private directory gets
      // an initial commit and a linked worktree. No user Git configuration.
      const repo = join(realpathSync(home), "Orbit");
      const git = (path: string, ...args: string[]) => {
        const result = Bun.spawnSync(["/usr/bin/git", "-C", path, ...args], {
          env: {
            PATH: "/usr/bin:/bin",
            HOME: home,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_AUTHOR_NAME: "Test",
            GIT_COMMITTER_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.invalid",
            GIT_COMMITTER_EMAIL: "test@example.invalid",
          },
        });
        if (result.exitCode) throw Error(result.stderr.toString());
        return result.stdout.toString().trim();
      };
      mkdirSync(repo);
      mkdirSync(`${repo}-taken`);
      git(repo, "init", "--quiet", "--template=", "--initial-branch", "main");
      await Bun.write(join(repo, "example.txt"), "Base commit\n");
      git(repo, "add", "--", "example.txt");
      git(
        repo,
        "update-ref",
        "HEAD",
        git(repo, "commit-tree", git(repo, "write-tree"), "-m", "Fixture"),
      );
      await local.useEchoFixture();
      await remote.useEchoFixture();
      await local.plugin("inf.projects", "open", {
        scratch: true,
        title: "Local notes",
      });
      const { workspace } = await remote.plugin("inf.projects", "open", {
        path: repo,
        title: "Remote project",
      });
      const { identity } = await remote.call("state.snapshot");
      const draftKey = (id: string) =>
        `inf.composer.v1:${JSON.stringify([identity.nodeId, `draft:${id}`, null])}`;
      await page.addInitScript((key) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            text: "",
            attachments: [],
            selectedProvider: "inf.provider-test",
            model: "echo-one",
            modelName: "Echo One",
            effort: "high",
          }),
        );
      }, draftKey(workspace.id));
      const requests: string[] = [];
      await connect(page, async (method, params) => {
        const rpc = params as {
          peer?: string;
          method?: string;
          params?: { method?: string };
        };
        if (
          method === "network.call" &&
          rpc.method === "plugin.call" &&
          rpc.params?.method === "createWorktree"
        )
          requests.push(rpc.peer ?? "");
        return local.call(method, params);
      });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const action = button("New worktree");
      const draft = page.getByRole("textbox", { name: "Message", exact: true });
      await button("Local notes").click();
      await button("New chat in Personal").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      expect(await action.count()).toBe(0);
      await button("Remote project").click();
      await button("New chat in Orbit").click();
      await draft.fill("Keep the current task");
      await action.click();
      const dialog = page.getByRole("dialog", { name: "New worktree" });
      const field = dialog.getByLabel("Worktree name");
      const create = button("Create worktree");
      await dialog.getByText("laptop", { exact: true }).waitFor();
      await field.fill("../escape");
      expect(await create.isDisabled()).toBe(true);
      await field.fill("taken");
      await create.click();
      await dialog.getByRole("alert").waitFor();
      await field.fill("fix-nav");
      await dialog.getByText("inf/fix-nav", { exact: true }).waitFor();
      await dialog.getByText(`${repo}-fix-nav`, { exact: true }).waitFor();
      await shot("desktop");
      await page.setViewportSize({ width: 390, height: 844 });
      await shot("mobile");
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await dialog.locator("form").evaluate((form) => {
        (form as HTMLFormElement).requestSubmit();
        (form as HTMLFormElement).requestSubmit();
      });
      await dialog.waitFor({ state: "hidden" });
      await button(
        "Choose a project on laptop. Current selection is Orbit · Orbit-fix-nav",
      ).waitFor();
      expect(requests).toEqual(["laptop", "laptop"]);
      expect(await draft.inputValue()).toBe("Keep the current task");
      const state = await remote.call("state.snapshot");
      expect(state.chats).toHaveLength(1);
      expect(state.workspaces).toHaveLength(2);
      expect((await local.call("state.snapshot")).workspaces).toHaveLength(1);
      const created = state.workspaces.find(
        (ws: { path: string }) => ws.path === `${repo}-fix-nav`,
      );
      expect(created.projectId).toBe(workspace.projectId);
      expect(git(repo, "branch", "--show-current")).toBe("main");
      expect(git(created.path, "branch", "--show-current")).toBe("inf/fix-nav");
      expect(await Bun.file(join(created.path, "example.txt")).text()).toBe(
        "Base commit\n",
      );
      const persisted = await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "{}"),
        draftKey(created.id),
      );
      expect(persisted).toMatchObject({
        selectedProvider: "inf.provider-test",
        model: "echo-one",
        modelName: "Echo One",
        effort: "high",
      });
      await shot("selected");
      await button("Send message").click();
      await page
        .getByText("Echo: Keep the current task", { exact: true })
        .waitFor();
      expect(await action.count()).toBe(0);
      expect((await remote.call("state.snapshot")).chats).toContainEqual(
        expect.objectContaining({ workspaceId: created.id }),
      );
      expect(errors).toEqual([]);
    } catch (reason) {
      await shot("failure");
      throw reason;
    } finally {
      if (process.env.INF_UI_EVIDENCE)
        console.info("Worktree screenshots", home);
      await browser.close();
      await Promise.all([local.stop(), remote.stop()]);
      relay.kill();
      await relay.exited;
    }
  },
  35000,
);
