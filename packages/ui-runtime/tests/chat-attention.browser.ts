import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("a folded subchat signals a pending question until the user replies, even with a queued follow-up", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    await core.useEchoFixture();
    const { chat } = await core.open("Checkout");
    const child = await core.conversation("subchat", {
      chatId: chat.id,
      workspaceId: chat.workspaceId,
      operationId: "child",
    });
    const chatId = child.id;
    await core.conversation("rename", {
      chatId,
      expectedRevision: child.revision,
      title: "Express pay",
    });
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "language", { value: "en-US" }),
    );
    await connect(page, core.call);
    await button("Checkout").click();
    const badge = button("Subchats of Checkout");
    const row = button("Express pay");
    await row.waitFor();
    await badge.click();
    await row.waitFor({ state: "hidden" });

    const request = await core.conversation("send", {
      chatId,
      operationId: "ask",
      text: "/ask Use the test account?",
    });
    await core.waitFor(request.id, "waiting_for_input");
    const followUp = await core.conversation("queue", {
      chatId,
      operationId: "follow-up",
      text: "/wait",
    });
    expect(followUp.status).toBe("queued");
    const badgeState = () => badge.getAttribute("data-chat-children");
    await expect.poll(badgeState).toBe("waiting");
    expect(await badge.getAttribute("aria-expanded")).toBe("false");
    expect(await row.isVisible()).toBe(false);
    await button("Subchats").locator('[data-chat-attention="true"]').waitFor();
    await button("Subchats").click();
    await page
      .locator('[data-slot="popover-content"]')
      .getByText("Needs you")
      .waitFor();
    await page.keyboard.press("Escape");
    await badge.click();
    const waiting = row.locator('[data-chat-status="waiting_for_input"]');
    expect(await waiting.innerText()).toBe("Needs you");
    await row.click();
    const reply = page.getByRole("textbox", { name: "Reply", exact: true });
    await reply.fill("Yes");
    // Opening the chat and drafting a reply do not answer the question.
    expect(await waiting.isVisible()).toBe(true);
    expect(await badgeState()).toBe("waiting");
    await reply.press("Enter");
    await core.waitFor(request.id, "completed");
    await core.waitFor(followUp.id, "running");
    await row.locator('[data-chat-status="running"]').waitFor();
    expect(await waiting.count()).toBe(0);
    expect(await badgeState()).toBe("running");
    await core.conversation("cancel", { turnId: followUp.id });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
