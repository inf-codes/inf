import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  draft,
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
