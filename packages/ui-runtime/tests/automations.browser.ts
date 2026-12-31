import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { newProfile, start, target } from "../../../apps/core/tests/harness";
import type { Task } from "../../../plugins/tasks-view/model";
import type { Snapshot } from "../src/client";
import { desktopHarness, startRelay } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("desktop and phone can schedule, edit and run a two-step automation on the same host", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const page = desktop.browser.pages()[0];
  const phone = mobile.page;
  const core = start();
  const tasks = async (): Promise<Task[]> =>
    core.plugin("inf.automation", "tasks");
  const shot = async (target: Page, name: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await target.screenshot({
        path: join(desktop.home, `automations-${name}.png`),
        animations: "disabled",
      });
  };
  const button = (target: Page, name: string) =>
    target.getByRole("button", { name, exact: true });
  const main = (target: Page) =>
    target.getByRole("main", { name: "Automations" });
  const action = (target: Page, name: string) =>
    main(target)
      .getByRole("article", { name: "Task details" })
      .getByRole("button", { name, exact: true });
  try {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Automation screenshots", desktop.home);
    await core.useEchoFixture();
    const { chat } = await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "Build review",
    });
    const turn = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      text: "Review the build",
      operationId: "initial",
    });
    await core.waitFor(turn.id, "completed");
    const { chat: empty } = await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "No replies",
    });
    for (const target of [page, phone])
      await target.emulateMedia({
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
    await desktop.connect(page, core.call);
    await button(page, "Automations").click();
    await main(page).getByRole("button", { name: "Create task" }).click();
    const form = page.getByRole("dialog", { name: "New task" });
    const source = form.getByLabel("Source chat");
    await source.selectOption(chat.id);
    expect(await source.locator(`option[value="${empty.id}"]`).count()).toBe(0);
    const title = "Build report";
    const steps = [
      "Check the latest build.",
      "Summarize failures and proposed fixes.",
    ];
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Agent instruction").fill(steps[1]);
    await button(page, "Add step").click();
    await form.getByLabel("Step 2", { exact: true }).fill(steps[0]);
    await button(page, "Move step 2 up").click();
    expect(await form.getByLabel("Step 1", { exact: true }).inputValue()).toBe(
      steps[0],
    );
    await form.getByLabel("Time zone").selectOption("UTC");
    await form.getByLabel("Run in").selectOption("new");

    const tab = (name: string) => form.getByRole("tab", { name, exact: true });
    await form.getByLabel("Delay").fill("3");
    await form.getByLabel("Time unit").click();
    await page.getByRole("option", { name: "Days" }).click();
    await tab("Date").click();
    await form
      .getByLabel("Date and time")
      .fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 16));
    await tab("Repeat").click();
    await form.getByText("Weekdays at 09:00", { exact: true }).waitFor();
    await form.getByLabel("Frequency").click();
    await page.getByRole("option", { name: "Custom cron" }).click();
    // Keep the first due time away from the test window regardless of CI clock.
    const minute = (new Date().getUTCMinutes() + 30) % 60;
    // 0 9 * * 1-5 is a preset, so it would correctly hide the custom input.
    const expression = `${minute || 1} 9 * * 1-5`;
    await form.getByLabel("Cron expression").fill(expression);
    await form.getByText(/^Next run ·/).waitFor();
    await shot(page, "create");
    await form.getByRole("button", { name: "Create task" }).click();
    await form.waitFor({ state: "hidden" });
    expect(await tasks()).toMatchObject([
      {
        source: chat.id,
        agent: { provider: "inf.provider-test" },
        plan: {
          title,
          steps,
          timezone: "UTC",
          target: "new",
          schedule: { kind: "cron", expression },
        },
      },
    ]);
    await action(page, "Pause").click();
    await action(page, "Resume").waitFor();
    expect((await tasks())[0].paused).toBe(true);
    await shot(page, "paused");

    // Use the packaged Expo HTML. The bridge forwards only the selected peer to
    // this same disposable Core, with no external relay or real provider.
    await phone.setViewportSize({ width: 390, height: 844 });
    await mobile.connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const rpc = params as { peer: string; method: string; params: object };
      if (rpc.peer !== "desktop") throw Error("Unexpected automation host");
      return core.call(rpc.method, rpc.params);
    });
    await button(phone, "Automations").tap();
    await action(phone, "Edit").tap();
    const edit = phone.getByRole("dialog", { name: "Edit task" });
    const updated = "Weekday build report";
    expect(await edit.getByLabel("Cron expression").inputValue()).toBe(
      expression,
    );
    await edit.getByLabel("Title").fill(updated);
    await edit.getByLabel("Title").blur();
    await edit.getByText(/^Next run ·/).waitFor();
    expect(await edit.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await shot(phone, "edit-phone");
    await edit.getByRole("button", { name: "Save changes" }).tap();
    await edit.waitFor({ state: "hidden" });
    expect((await tasks())[0].plan.title).toBe(updated);
    // Resume immediately, before the next background fetch can replace a
    // stale revision. The editor must publish its save receipt synchronously.
    await action(phone, "Resume").tap();
    await action(phone, "Pause").waitFor();
    expect((await tasks())[0].paused).toBe(false);
    await action(phone, "Run now").tap();
    await expect
      .poll(async () => (await tasks())[0].recent[0]?.status, {
        timeout: 15000,
      })
      .toBe("completed");
    const [task] = await tasks();
    expect(task.recent).toHaveLength(1);
    expect(task.recent[0].chatId).not.toBe(chat.id);
    const snapshot: Snapshot = await core.call("state.snapshot");
    expect(
      snapshot.messages
        .filter((m) => m.chatId === task.recent[0].chatId && m.role === "user")
        .map((m) => m.text),
    ).toEqual(steps);
    expect(snapshot.turns.filter((t) => t.chatId === chat.id)).toHaveLength(1);
    await main(phone).locator('[data-status="completed"]').waitFor();
    expect(
      await phone.evaluate(
        () => document.documentElement.scrollWidth === innerWidth,
      ),
    ).toBe(true);
    await button(phone, "Show steps").click();
    await main(phone).getByText("Step 2 · completed").waitFor();
    await button(phone, "Hide steps").click();
    await shot(phone, "completed-phone");
    await main(page).getByText(updated, { exact: true }).first().waitFor();
    await main(page).locator('[data-status="completed"]').waitFor();
    await shot(page, "completed");
    await action(page, "Archive").click();
    await button(page, "Confirm archive").click();
    await expect.poll(tasks).toEqual([]);
    expect(desktop.errors).toEqual([]);
    expect(mobile.errors).toEqual([]);
  } catch (error) {
    await shot(page, "failure");
    await shot(phone, "failure-phone");
    throw error;
  } finally {
    await desktop.browser.close();
    await mobile.browser.close();
    await core.stop();
  }
}, 55_000);

test("Automations lists both computers and routes creation and changes to the chosen owner", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const relay = startRelay();
  const url = new TextDecoder()
    .decode((await relay.stdout.getReader().read()).value)
    .trim();
  const desk = newProfile(),
    laptop = newProfile();
  const provision = Bun.spawnSync([
    join(
      target,
      "debug",
      process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
    ),
    "provision",
    url,
    `node:desk=${desk}`,
    `node:laptop=${laptop}`,
  ]);
  const local = start(desk),
    remote = start(laptop);
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    expect(provision.exitCode).toBe(0);
    for (const [core, name] of [
      [local, "desktop"],
      [remote, "notebook"],
    ] as const) {
      await core.useEchoFixture();
      const { chat } = await core.plugin("inf.projects", "open", {
        scratch: true,
        title: name,
      });
      const turn = await core.conversation("send", {
        chatId: chat.id,
        providerId: "inf.provider-test",
        text: "Analyze the build",
        operationId: "init",
      });
      await core.waitFor(turn.id, "completed");
      await core.plugin("inf.automation", "create", {
        source: chat.id,
        requestId: "initial",
        plan: {
          title: `Review on ${name}`,
          steps: ["Review"],
          target: "source",
          timezone: "UTC",
          schedule: { kind: "delay", minutes: 60 },
        },
      });
    }
    await connect(page, local.call);
    await button("Automations").click();
    const app = page.getByRole("main", { name: "Automations" });
    await app.getByRole("button", { name: /Review on desktop/ }).waitFor();
    await app
      .getByRole("button", { name: /Review on notebook/ })
      .waitFor({ timeout: 18000 });
    if (process.env.INF_UI_EVIDENCE) {
      console.log("Multi-node automations", home);
      await page.screenshot({
        path: join(home, "automations-network.png"),
        animations: "disabled",
      });
    }
    await app
      .getByRole("combobox", { name: "Computer" })
      .selectOption({ label: "laptop" });
    await button("Pause").click();
    await button("Resume").waitFor();
    expect((await remote.plugin("inf.automation", "tasks"))[0].paused).toBe(
      true,
    );
    expect((await local.plugin("inf.automation", "tasks"))[0].paused).toBe(
      false,
    );
    await app.getByRole("button", { name: "Create task" }).click();
    const form = page.getByRole("dialog", { name: "New task" });
    expect(
      await form
        .getByLabel("Source chat")
        .locator("option:checked")
        .innerText(),
    ).toBe("notebook");
    await form.getByLabel("Agent instruction").fill("Read remote changes");
    await form.getByRole("button", { name: "Create task" }).click();
    await app.getByRole("heading", { name: "Read remote changes" }).waitFor();
    expect(await remote.plugin("inf.automation", "tasks")).toHaveLength(2);
    expect(await local.plugin("inf.automation", "tasks")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await remote.stop();
    await local.stop();
    relay.kill();
    await relay.exited;
  }
}, 45000);
