import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("the shared ApprovalCard submits a real multi-field provider question once", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start();
  try {
    const { chat } = await core.open("Review the project");
    const { id } = await core.conversation("send", {
      chatId: chat.id,
      text: "/form",
      operationId: "ask",
      providerId: "inf.provider-test",
    });
    await core.waitFor(id, "waiting_for_input");
    const page = browser.pages()[0];
    await connect(page, core.call);
    const form = page.getByRole("group", { name: "Choose a test setup" });
    // Missing shared control styles leave the labels clickable but collapse
    // the checkboxes and run the answers together as a line of plain text.
    const choices = form.getByRole("checkbox");
    await choices.first().waitFor();
    const first = await choices.nth(0).boundingBox();
    const second = await choices.nth(1).boundingBox();
    expect(first?.width).toBeGreaterThanOrEqual(16);
    expect(second?.y).toBeGreaterThanOrEqual((first?.y ?? 0) + 16);
    await form.getByText("Desktop", { exact: true }).click();
    await form.getByText("Phone", { exact: true }).click();
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, "question.png"),
        animations: "disabled",
      });
    await form.getByRole("button", { name: "Next question" }).click();
    await page.setViewportSize({ width: 360, height: 720 });
    await form.getByPlaceholder("Your answer…").fill("both");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    await form.getByRole("button", { name: "Submit response" }).click();
    await form.waitFor({ state: "hidden" });
    await core.waitFor(id, "completed");
    const history = await core.conversation("history", { chatId: chat.id });
    expect(history.map((m: { text: string }) => m.text)).toEqual([
      "/form",
      "Which platforms? — Desktop, Phone\nAny extra details? — both",
      'Echo: {"details":["both"],"target":["desktop","phone"]}',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 25000);
