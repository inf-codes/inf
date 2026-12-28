import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright-core";
import composer from "../../../plugins/chat-composer/locales/ru.json";
import list from "../../../plugins/chat-list/locales/ru.json";
import renderer from "../../../plugins/chat-renderer/locales/ru.json";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import control from "../../../plugins/inf-control/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import {
  button,
  capture,
  composerBox,
  pair,
  selectChat,
  send,
  text,
} from "./fixtures/inf-control";

const toggle = (page: Page, checked: boolean) =>
  page.getByRole("switch", {
    name: `${control.autoArchive} ${copy.computer}`,
    checked,
    exact: true,
  });

const sidebar = (page: Page) =>
  page.getByRole("region", { name: list.chats, exact: true });

const worktreeLink = (page: Page) =>
  page.getByRole("button", {
    name: control.open.replace("{{title}}", copy.branchTitle),
  });

test("the computer archives completed workers for both pages and honors a manual restore", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair();
  const pc = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 940 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const pages = [pc, phone];
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(9000);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      await page.evaluate(() => {
        location.hash = "/settings/inf-control/tasks";
      });
      await toggle(page, false).waitFor();
      await text(page, control.archiveHint).waitFor();
    }
    // Keep the phone's old snapshot while the PC makes two newer choices.
    // The value matches again, but the delayed phone write must be rejected.
    await host.link("hold");
    await toggle(pc, false).click();
    await toggle(pc, true).click();
    await toggle(pc, false).waitFor();
    await toggle(phone, false).tap();
    await toggle(phone, false)
      .and(phone.locator('[aria-busy="true"]'))
      .waitFor();
    await host.link("resume");
    await text(phone, control.failed).waitFor();
    for (const page of pages) await toggle(page, false).waitFor();
    await button(phone, control.close).tap();
    // Also deliver a successful phone response after the PC has superseded
    // it. The switch must follow the latest owner snapshot.
    await host.link("hold");
    await toggle(phone, false).tap();
    await toggle(pc, true).click();
    await toggle(pc, false).waitFor();
    await host.link("resume");
    await toggle(phone, false)
      .and(phone.locator('[aria-busy="false"]'))
      .waitFor();
    await toggle(phone, false).tap();
    for (const page of pages) {
      await toggle(page, true).waitFor();
      await page
        .getByRole("combobox")
        .filter({
          hasText: control.limit.replace("{{limit}}", "8"),
        })
        .waitFor();
      await capture(page, page === pc ? "desktop-settings" : "phone-settings");
    }
    await toggle(pc, true).focus();
    await pc.keyboard.press("Space");
    await toggle(phone, false).waitFor();
    expect(
      await toggle(pc, false).evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await phone.setViewportSize({ width: 320, height: 680 });
    await toggle(phone, false).tap();
    await toggle(pc, true).waitFor();
    await toggle(phone, true).evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await capture(phone, "phone-settings-320");
    await toggle(phone, true).tap();
    await toggle(pc, false).waitFor();
    await phone.setViewportSize({ width: 390, height: 844 });
    await host.link("drop");
    await text(phone, control.offline).waitFor();
    expect(await toggle(phone, false).isDisabled()).toBe(true);
    await toggle(pc, false).click();
    await host.link("resume");
    for (const page of pages) {
      await toggle(page, true).waitFor();
      await page.evaluate(() => {
        location.hash = "/";
      });
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await composerBox(pc).fill(copy.draft);
    await send(phone, copy.delegate);
    for (const page of pages) {
      await text(page, copy.last).waitFor();
      const tasks = page.getByRole("button", {
        name: new RegExp(`^${control.tasks}`),
      });
      await tasks.filter({ hasText: control.history }).click();
      const dialog = page.getByRole("dialog");
      for (const body of [
        copy.question,
        copy.clarification,
        copy.designReport,
        copy.copyReport,
      ])
        await dialog.getByText(body, { exact: true }).waitFor();
      expect(await dialog.getByRole("listitem").count()).toBe(6);
      await button(page, control.close).click();
    }
    await send(phone, copy.archiveBranch);
    await button(phone, control.confirmStart).tap();
    await text(pc, copy.branchAsk).waitFor();
    const workerId = await worktreeLink(pc).getAttribute("title");
    expect(workerId).toBeTruthy();
    await worktreeLink(pc).click();
    await text(pc, copy.branchWaiting).waitFor();
    await composerBox(pc).fill(copy.workerDraft);
    await send(phone, copy.branchContinue);
    await text(pc, copy.branchComplete).waitFor();
    await text(phone, copy.branchSummary).waitFor();
    await button(pc, composer.restore).waitFor();
    await capture(pc, "desktop-current-worker");
    await selectChat(pc, copy.original);
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    // Reopening a virtualized thread can restore the old link's reading
    // position. Navigate to the latest report before checking its text.
    const history = pc.getByRole("region", {
      name: renderer.messages,
      exact: true,
    });
    await history.getByRole("listitem").first().waitFor();
    await history.press("End");
    for (const page of pages) {
      await text(page, copy.branchSummary).waitFor();
      if (page === phone) await button(phone, workbench.open).tap();
      const chats = sidebar(page);
      await chats.getByText(copy.original, { exact: true }).waitFor();
      await chats
        .getByText(copy.branchTitle, { exact: true })
        .waitFor({ state: "hidden" });
      await button(page, list.archiveTab).click();
      for (const title of [copy.design, copy.copy, copy.branchTitle])
        await chats.getByText(title, { exact: true }).waitFor();
      expect(
        await chats.getByText(copy.original, { exact: true }).count(),
      ).toBe(0);
      await capture(page, page === pc ? "desktop-archive" : "phone-archive");
    }
    await sidebar(pc)
      .getByText(copy.design, { exact: true })
      .click({ button: "right" });
    await pc.getByRole("menuitem", { name: list.restore }).click();
    for (const page of pages) {
      const chats = sidebar(page);
      await chats
        .getByText(copy.design, { exact: true })
        .waitFor({ state: "hidden" });
      await button(page, list.archiveTab).click();
      await chats.getByText(copy.design, { exact: true }).waitFor();
      expect(await chats.getByText(copy.copy, { exact: true }).count()).toBe(0);
    }
    await sidebar(phone).getByText(copy.original, { exact: true }).tap();
    expect(await worktreeLink(phone).getAttribute("title")).toBe(workerId);
    await worktreeLink(phone).tap();
    await text(phone, copy.branchComplete).waitFor();
    await button(phone, composer.restore).waitFor();
    await capture(phone, "phone-worker-link");
    await button(phone, composer.restore).tap();
    await composerBox(phone).waitFor();
    await sidebar(pc).getByText(copy.branchTitle, { exact: true }).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    expect(await text(pc, copy.branchSummary).isVisible()).toBe(true);
    await selectChat(pc, copy.branchTitle);
    await text(pc, copy.branchComplete).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.workerDraft);
    await capture(pc, "desktop-restored-worker");
    expect(errors).toEqual([]);
  } catch (error) {
    await capture(pc, "debug-desktop");
    await capture(phone, "debug-phone");
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);
