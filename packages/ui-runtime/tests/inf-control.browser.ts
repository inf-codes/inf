import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("Inf Control delegates between real chats, displays the graph and stops a chain on mobile", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start();
  try {
    await core.useEchoFixture();
    const { chat: worker } = await core.open("Worker");
    const { chat: owner, project } = await core.open("Coordinator");
    const overview = () => core.plugin("inf.inf-control", "overview");
    const page = browser.pages()[0];
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const shot = async (name: string) => {
      if (!process.env.INF_UI_EVIDENCE) return;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await page.screenshot({
        path: join(home, `${name}.png`),
        animations: "disabled",
      });
    };
    const chatTasks = page.getByRole("button", { name: /^Chat tasks/ });
    const inbox = page.getByRole("dialog", { name: "Chat tasks" });
    const graph = page.getByRole("main", { name: "Agent Graph" });

    await button("Settings").click();
    await button("Inf Control").click();
    await page.getByRole("combobox", { name: "Message limit" }).click();
    await page.getByRole("option", { name: "Up to 4 messages" }).click();
    await button("Change limit").click();
    await expect.poll(async () => (await overview()).limit).toBe(4);
    await button("Change limit").waitFor({ state: "hidden" });
    await page
      .getByRole("switch", { name: "Auto-archive worker chats" })
      .click();
    await expect.poll(async () => (await overview()).autoArchive).toBe(true);
    await shot("inf-control-settings");
    await button("Close settings").click();

    await page
      .getByRole("heading", { name: "Coordinator", exact: true })
      .waitFor();
    // A worktree proposal is visible in the source chat. Declining it
    // must not launch a worker, add a chat or create a Git worktree.
    const review = await core.plugin("inf.inf-control", "request", {
      chatId: owner.id,
      arguments: {
        action: "start",
        title: "Worktree review",
        message: "Review changes in isolation",
        worktree: "new:review-ui",
      },
    });
    expect(review.status).toBe("awaiting_confirmation");
    await button("Review request for Worktree review").click();
    await page
      .getByText(`${project.path}-review-ui`, { exact: true })
      .waitFor();
    await page.getByText("inf/review-ui", { exact: true }).waitFor();
    await shot("inf-control-review");
    await page.setViewportSize({ width: 320, height: 640 });
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.clientWidth === el.scrollWidth),
    ).toBe(true);
    await shot("inf-control-review-mobile");
    await button("Decline").click();
    await button("Confirm").waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1200, height: 800 });
    expect((await overview()).proposals).toHaveLength(0);
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    await button("Delegate task").click();
    const form = page.getByRole("dialog", { name: "Delegate task" });
    await form.getByRole("combobox", { name: "Destination chat" }).click();
    await page.getByRole("option", { name: "Worker", exact: true }).click();
    const task = "Check the release notes";
    await form.getByLabel("Message", { exact: true }).fill(task);
    await shot("inf-control-delegate");
    await button("Send task").click();
    await form.waitFor({ state: "hidden" });
    await chatTasks.click();
    await inbox.getByText(task, { exact: true }).waitFor();
    const [delivery] = (await overview()).deliveries;
    expect(delivery).toMatchObject({
      from: owner.id,
      to: worker.id,
      text: task,
      assignment: true,
    });
    await inbox.getByRole("button", { name: "Agent Graph" }).click();
    await graph.getByRole("region", { name: "Assignment graph" }).waitFor();
    await shot("inf-control-graph");
    await button("From Coordinator to Worker").click();
    await page
      .getByRole("list", { name: "Task messages" })
      .getByText(task)
      .waitFor();
    await button("Open worker chat").click();
    await page.getByRole("heading", { name: "Worker", exact: true }).waitFor();

    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark" });
    const rail = page.getByRole("navigation", { name: "Tools" });
    expect(await rail.evaluate((el) => el.clientWidth === el.scrollWidth)).toBe(
      true,
    );
    await shot("inf-control-worker-mobile");
    await chatTasks.click();
    await button("Reply").click();
    const reply = page.getByRole("dialog", { name: "Reply to agent" });
    const result = "Release notes checked";
    await reply.getByLabel("Message", { exact: true }).fill(result);
    await shot("inf-control-reply-mobile");
    await button("Send reply").click();
    await inbox.getByText(result, { exact: true }).waitFor();
    expect(
      await inbox.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    expect((await overview()).deliveries).toContainEqual(
      expect.objectContaining({
        from: worker.id,
        to: owner.id,
        text: result,
        assignment: false,
        taskId: delivery.taskId,
      }),
    );
    await shot("inf-control-tasks-mobile");
    await inbox.getByRole("button", { name: "Agent Graph" }).first().click();
    await button("Messages between Coordinator and Worker").waitFor();
    expect(
      await graph.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    await shot("inf-control-graph-mobile");
    await button("Messages between Coordinator and Worker").click();
    await page
      .getByRole("list", { name: "Task messages" })
      .getByText(result)
      .waitFor();
    await button("Open worker chat").click();
    await chatTasks.click();
    await inbox.getByRole("button", { name: "Stop chain" }).first().click();
    await button("Stop").click();
    await chatTasks.click();
    await inbox.getByText("Chain closed").first().waitFor();
    expect(
      (await overview()).deliveries.map(
        (row: { stopped: boolean }) => row.stopped,
      ),
    ).toEqual([true, true]);
    await page.keyboard.press("Escape");
    await button("Delegate task").click();
    await form.getByLabel("Title", { exact: true }).fill("Proofreader");
    await form.getByLabel("Message", { exact: true }).fill("Check spelling");
    await button("Send task").click();
    await form.waitFor({ state: "hidden" });
    await button("Open Proofreader").waitFor();
    // A provider link is an invitation, never an unsolicited chat switch.
    expect(
      await page
        .getByRole("heading", { name: "Worker", exact: true })
        .isVisible(),
    ).toBe(true);
    await button("Open Proofreader").click();
    await page
      .getByRole("heading", { name: "Proofreader", exact: true })
      .waitFor();
    expect((await overview()).deliveries).toHaveLength(3);
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    const skill = page.getByRole("button", {
      name: /\$inf\.inf-control:delegate/,
    });
    await composer.fill("$inf.inf-control:del");
    await skill.click();
    expect(await composer.inputValue()).toBe("$inf.inf-control:delegate ");
    await composer.fill("");
    await button("Plugins").click();
    await page.getByLabel("Search plugins").fill("Inf Control");
    await button("Details for Inf Control").click();
    const details = page.getByRole("main", {
      name: "Inf Control",
      exact: true,
    });
    await details.getByText("Interface + Server", { exact: true }).waitFor();
    await details.getByText("Interface permissions", { exact: true }).waitFor();
    await details.getByText("Server permissions", { exact: true }).waitFor();
    await details.getByText(/rpc:inf.inf-control\/overview/).waitFor();
    await details.getByText(/workspaces.create/).waitFor();
    const toggle = (action: string) =>
      page.getByRole("switch", {
        name: `${action} inf.inf-control`,
        exact: true,
      });
    await toggle("Disable").click();
    await toggle("Enable").waitFor();
    const serverEnabled = async () =>
      (await core.call("state.snapshot")).plugins.find(
        (plugin: { id: string }) => plugin.id === "inf.inf-control",
      )?.enabled;
    expect(await serverEnabled()).toBe(false);
    await button("Close plugins").click();
    await button("Delegate task").waitFor({ state: "detached" });
    expect(await chatTasks.count()).toBe(0);
    expect(await button("Agent Graph").count()).toBe(0);
    await composer.fill("$inf.inf-control:del");
    expect(await skill.count()).toBe(0);
    await composer.fill("");
    await button("Plugins").click();
    await toggle("Enable").click();
    await toggle("Disable").waitFor();
    expect(await serverEnabled()).toBe(true);
    await button("Close plugins").click();
    await button("Delegate task").waitFor();
    await composer.fill("/delegate");
    await skill.waitFor();
    await composer.press("Tab");
    expect(await composer.inputValue()).toBe("$inf.inf-control:delegate ");
    expect((await overview()).deliveries).toHaveLength(3);
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Inf Control screenshots", home);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);
