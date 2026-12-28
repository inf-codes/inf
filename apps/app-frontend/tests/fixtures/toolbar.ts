import type { Page } from "playwright-core";

export async function revealChatActions(page: Page) {
  const trigger = page.locator("[data-chat-tools-trigger]");
  if (
    (await trigger.isVisible()) &&
    (await trigger.getAttribute("aria-expanded")) !== "true"
  )
    await trigger.click();
}
