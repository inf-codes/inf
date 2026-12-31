import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  automation,
  draft,
  savedPlan,
  savedRequest,
  setupProposal,
} from "../../../apps/core/tests/automation-fixture";
import { desktopHarness } from "./browser";

test("automation drafts survive closing the editor and require explicit review before scheduling", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const { core, chat, send, query } = await setupProposal();
  const page = browser.pages()[0];
  const card = page.getByRole("article", { name: "Automation draft" });
  const review = card.getByRole("button", { name: "Review automation" });
  const dialog = page.getByRole("dialog", { name: "Review automation" });
  const title = dialog.getByLabel("Title", { exact: true });
  const instruction = dialog.getByLabel("Agent instruction");
  async function shot(label: string) {
    if (!process.env.INF_UI_EVIDENCE) return;
    const path = join(home, `automation-proposal-${label}.png`);
    await page.screenshot({ path, animations: "disabled" });
    console.log("Automation screenshot", path);
  }
  try {
    await send("draft");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, core.call);
    await card.getByText(draft.title).waitFor();
    expect(await card.innerText()).toContain("15 min after confirmation");
    await shot("desktop");
    await review.click();
    expect(await title.inputValue()).toBe(draft.title);
    expect(await instruction.inputValue()).toBe(draft.steps[0]);
    const source = dialog.getByLabel("Source chat");
    expect(await source.isDisabled()).toBe(true);
    expect(await source.inputValue()).toBe(chat.id);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await query("tasks")).toEqual([]);
    await page.setViewportSize({ width: 320, height: 680 });
    await page.reload();
    await review.waitFor();
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await shot("phone");
    await review.click();
    await title.fill("Edited by user");
    await instruction.fill("Report failed jobs.");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await shot("editor");
    expect(await query("tasks")).toEqual([]);
    await dialog.getByRole("button", { name: "Confirm and schedule" }).click();
    await dialog.waitFor({ state: "hidden" });
    await card.waitFor({ state: "hidden" });
    const tasks = await query("tasks");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      source: chat.id,
      plan: {
        ...draft,
        title: "Edited by user",
        steps: ["Report failed jobs."],
        timezone: await page.evaluate(
          () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        ),
      },
    });

    await send("fallback");
    await card
      .getByRole("button", { name: "Dismiss automation draft" })
      .click();
    await card.waitFor({ state: "hidden" });
    expect(await query("proposals", { source: chat.id })).toEqual([]);
    expect(await query("tasks")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("redacted assistant text is an editable draft, never a tool receipt", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const { core, chat, send, query } = await setupProposal();
  const page = browser.pages()[0];
  const card = page.getByRole("article", { name: "Automation draft" });
  const review = card.getByRole("button", { name: "Review automation" });
  const dialog = page.getByRole("dialog", { name: "Review automation" });
  const submit = dialog.getByRole("button", { name: "Confirm and schedule" });
  const title = dialog.getByLabel("Title", { exact: true });
  const writes: unknown[] = [];
  try {
    const turn = await send(savedRequest);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, async (method, params) => {
      if (
        method === "plugin.call" &&
        "plugin" in params &&
        params.plugin === automation &&
        "method" in params &&
        !["preview", "proposals", "tasks"].includes(String(params.method))
      ) {
        writes.push(params);
        if (writes.length === 1 && params.method === "create") {
          await core.call(method, params);
          throw Error("Lost automation response");
        }
      }
      return core.call(method, params);
    });
    await card.getByText(savedPlan.title).waitFor();
    expect(await page.locator("body").innerText()).not.toContain(
      "PROPOSE_AUTOMATION",
    );
    expect(await query("proposals", { source: chat.id })).toEqual([]);
    if (process.env.INF_UI_EVIDENCE) {
      const path = join(home, "automation-saved-message.png");
      await page.screenshot({ path, animations: "disabled" });
      console.log("Saved automation screenshot", path);
    }
    await review.click();
    expect(await title.inputValue()).toBe(savedPlan.title);
    expect(await dialog.getByLabel("Agent instruction").inputValue()).toBe(
      savedPlan.steps[0],
    );
    expect(await dialog.getByLabel("Delay").inputValue()).toBe("1");
    expect(await dialog.getByLabel("Time unit").innerText()).toContain("Hours");
    expect(await dialog.getByLabel("Source chat").isDisabled()).toBe(true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    await send("forged attributes");
    await send("bad schedule");
    await send("unsupported tag");
    await page
      .getByText(/OTHER_TOOL/)
      .first()
      .waitFor();
    expect(await card.count()).toBe(1);
    expect(await query("tasks")).toEqual([]);
    expect(writes).toEqual([]);
    // A lost response must be safe to retry, even after newer chat turns.
    const edited = "Отправить привет";
    await review.click();
    await title.fill(edited);
    await submit.click();
    await dialog.getByRole("alert").waitFor();
    expect(await query("tasks")).toHaveLength(1);
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    const receipt = page
      .getByRole("status")
      .filter({ hasText: `Task created · ${edited}` });
    await receipt.waitFor();
    await page.reload();
    await receipt.waitFor();
    await page
      .getByText("Checking draft…")
      .first()
      .waitFor({ state: "hidden" });
    expect(await review.count()).toBe(0);
    const tasks = await query("tasks");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      source: chat.id,
      plan: {
        title: edited,
        steps: savedPlan.steps,
        schedule: savedPlan.schedule,
        target: "source",
      },
    });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0]).toMatchObject({
      plugin: automation,
      method: "create",
      params: { source: chat.id, turnId: turn.id },
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);
