import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import browserPlugin from "../../../plugins/browser/locales/ru.json";
import composer from "../../../plugins/chat-composer/locales/ru.json";
import list from "../../../plugins/chat-list/locales/ru.json";
import renderer from "../../../plugins/chat-renderer/locales/ru.json";
import predictions from "../../../plugins/composer-predictions/locales/ru.json";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import control from "../../../plugins/inf-control/locales/ru.json";
import store from "../../../plugins/plugins/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import { pair } from "./fixtures/inf-control";

const folder = process.env.INF_CONTROL_PREVIEW_DIR;
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const text = (page: Page, value: string) =>
  page.getByText(value, { exact: true }).filter({ visible: true }).first();
const composerBox = (page: Page) =>
  page.locator("[data-chat-composer] textarea");
const tasks = (page: Page) =>
  page.getByRole("button", { name: new RegExp(`^${control.tasks}`) });
const link = (page: Page, name: string) =>
  page.getByRole("button", {
    name: new RegExp(control.open.replace("{{title}}", name)),
  });

async function capture(page: Page, name: string) {
  if (!folder) return;
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.screenshot({
    path: join(folder, `${name}.png`),
    animations: "disabled",
  });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

async function send(page: Page, prompt: string) {
  await composerBox(page).fill(prompt);
  await button(page, composer.send).click();
}

async function selectChat(page: Page, title: string) {
  const sidebar = button(page, workbench.open);
  if (await sidebar.isVisible()) await sidebar.click();
  await page
    .getByRole("region", { name: list.chats, exact: true })
    .getByText(title, { exact: true })
    .click();
}

test("a real desktop and paired phone see one model request, reports and a local-only open action", async () => {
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
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const pages = [pc, phone];
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    await button(phone, workbench.open).tap();
    for (const page of pages) {
      await text(page, copy.original).click();
      await text(page, copy.initialAnswer).waitFor();
    }
    await composerBox(pc).fill(copy.draft);
    await send(phone, copy.create);
    for (const page of pages) {
      await text(page, copy.created).waitFor();
      await link(page, copy.empty).waitFor();
      expect(await link(page, copy.empty).count()).toBe(1);
    }
    await pc.getByText(list.pinned).first().waitFor();
    await capture(pc, "desktop-chats");
    await capture(phone, "phone-chats");
    await link(phone, copy.empty).tap();
    await text(phone, copy.empty).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    expect(await text(pc, copy.created).isVisible()).toBe(true);
    await selectChat(phone, copy.renamed);
    await send(phone, copy.delegate);
    for (const page of pages) {
      await text(page, copy.last).waitFor();
      await tasks(page).waitFor();
    }
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    await capture(pc, "desktop-reports");
    await capture(phone, "phone-reports");
    for (const page of pages) {
      await tasks(page).click();
      const dialog = page.getByRole("dialog");
      for (const body of [
        copy.designPrompt,
        copy.copyPrompt,
        copy.question,
        copy.clarification,
        copy.designReport,
        copy.copyReport,
      ]) {
        await dialog.getByText(body, { exact: true }).waitFor();
      }
      expect(await dialog.getByRole("listitem").count()).toBe(6);
      expect(
        await dialog
          .getByText(
            control.count.replace("{{used}}", "6").replace("{{limit}}", "8"),
            { exact: false },
          )
          .count(),
      ).toBe(6);
      await capture(page, page === pc ? "desktop-tasks" : "phone-tasks");
      await dialog
        .getByRole("button", { name: control.close, exact: true })
        .click();
      await selectChat(page, copy.design);
      await text(page, copy.designAnswer).waitFor();
      await text(page, copy.clarification).waitFor();
      await text(page, copy.designPrompt).waitFor();
      const source = renderer.agentMessage.replace("{{title}}", copy.renamed);
      expect(await page.getByText(source, { exact: true }).count()).toBe(2);
      await capture(
        page,
        page === pc ? "desktop-clarification" : "phone-clarification",
      );
      await selectChat(page, copy.copy);
      await text(page, copy.copyAnswer).waitFor();
      await text(page, copy.copyPrompt).waitFor();
      expect(await page.getByText(source, { exact: true }).count()).toBe(1);
      for (const privateBody of [copy.question, copy.clarification]) {
        expect(await page.getByText(privateBody).count()).toBe(0);
      }
      await selectChat(page, copy.renamed);
      await text(page, copy.last).waitFor();
    }
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    await send(phone, copy.branch);
    for (const page of pages) {
      await button(page, control.confirmStart).waitFor();
      await button(page, control.decline).waitFor();
      await text(page, "inf/release-links").waitFor();
      await text(page, control.pending).waitFor();
      expect(await tasks(page).innerText()).toContain(control.history);
      await capture(page, page === pc ? "desktop-worktree" : "phone-worktree");
    }
    await selectChat(phone, copy.empty);
    await selectChat(phone, copy.renamed);
    await button(phone, control.decline).tap();
    for (const page of pages) {
      await text(
        page,
        control.declined.replace("{{title}}", copy.branchTitle),
      ).waitFor();
      expect(await button(page, control.confirmStart).count()).toBe(0);
      expect(await link(page, copy.branchTitle).count()).toBe(0);
    }
    await send(phone, copy.branch);
    await button(pc, control.confirmStart).waitFor();
    await button(phone, control.confirmStart).tap();
    for (const page of pages) {
      await link(page, copy.branchTitle).waitFor();
      expect(await button(page, control.confirmStart).count()).toBe(0);
    }
    await link(phone, copy.branchTitle).tap();
    await text(phone, copy.branchComplete).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    await selectChat(phone, copy.renamed);
    await send(phone, copy.waiting);
    await text(phone, copy.waitingAnswer).waitFor();
    for (const page of pages) {
      await tasks(page).filter({ hasText: copy.waitingTitle }).waitFor();
      await capture(page, page === pc ? "desktop-active" : "phone-active");
    }
    await tasks(phone).tap();
    const dialog = phone.getByRole("dialog");
    await dialog.getByText(copy.waitingMessage, { exact: true }).waitFor();
    await dialog
      .getByRole("button", { name: control.stop, exact: true })
      .first()
      .tap();
    await dialog.getByText(copy.waitingTitle, { exact: true }).waitFor();
    await capture(phone, "phone-stop");
    await button(phone, control.confirmStop).tap();
    await dialog.waitFor({ state: "hidden" });

    for (const page of pages) {
      await tasks(page).filter({ hasText: control.history }).waitFor();
      await page.evaluate(() => {
        location.hash = "/settings/inf-control/tasks";
      });
      await text(page, control.example.team).waitFor();
      await capture(page, page === pc ? "desktop-policy" : "phone-policy");
    }
    const policy = phone
      .getByRole("combobox")
      .filter({ hasText: control.limit.replace("{{limit}}", "8") });
    await policy.tap();
    await phone.getByRole("option", { name: control.off }).tap();
    await button(phone, control.disable).tap();
    for (const page of pages) {
      await page
        .getByRole("combobox")
        .filter({ hasText: control.off })
        .waitFor();
      await button(page, store.title).click();
      const search = page.getByRole("searchbox");
      for (const neighbor of [browserPlugin.title, predictions.title]) {
        await search.fill(neighbor);
        await page
          .getByRole("switch", { name: neighbor, exact: true, checked: true })
          .waitFor();
      }
      await search.fill(control.title);
      await page.getByRole("switch", { name: control.title }).waitFor();
      await capture(page, page === pc ? "desktop-plugins" : "phone-plugins");
      await button(
        page,
        store.details.replace("{{name}}", control.title),
      ).click();
      await text(page, store.guides["inf-control"].overview).waitFor();
      await capture(page, page === pc ? "desktop-help" : "phone-help");
    }
    for (const checked of [false, true]) {
      await phone
        .getByRole("switch", { name: control.title, exact: true })
        .tap();
      for (const page of pages) {
        await page
          .getByRole("switch", { name: control.title, exact: true, checked })
          .waitFor();
      }
    }
    expect(errors).toEqual([]);
  } catch (error) {
    for (const page of pages) {
      if (page.isClosed()) continue;
      if (folder)
        await page.screenshot({
          path: join(
            folder,
            page === pc ? "debug-desktop.png" : "debug-phone.png",
          ),
        });
      console.error((await page.locator("body").innerText()).slice(-800));
    }
    console.error(errors);
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 120000);
