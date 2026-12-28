import { expect, test } from "bun:test";
import { join } from "node:path";
import { isObject } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import browserPlugin from "../../../plugins/browser/locales/ru.json";
import list from "../../../plugins/chat-list/locales/ru.json";
import renderer from "../../../plugins/chat-renderer/locales/ru.json";
import predictions from "../../../plugins/composer-predictions/locales/ru.json";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import control from "../../../plugins/inf-control/locales/ru.json";
import store from "../../../plugins/plugins/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import {
  button,
  capture,
  composerBox,
  folder,
  pair,
  selectChat,
  send,
  text,
} from "./fixtures/inf-control";

const tasks = (page: Page) =>
  page.getByRole("button", { name: new RegExp(`^${control.tasks}`) });
const link = (page: Page, name: string) =>
  page.getByRole("button", {
    name: new RegExp(control.open.replace("{{title}}", name)),
  });

test("one unlimited exchange stays stoppable across three pages on both clients", async () => {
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
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    await pc.evaluate(() => {
      location.hash = "/settings/inf-control/tasks";
    });
    const archive = (checked: boolean) =>
      pc.getByRole("switch", {
        name: `${control.autoArchive} ${copy.computer}`,
        checked,
        exact: true,
      });
    await archive(false).click();
    await archive(true).waitFor();
    await pc.evaluate(() => {
      location.hash = "/";
    });
    for (const page of [pc, phone]) {
      page.setDefaultTimeout(12000);
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await send(phone, copy.exchange);
    for (const page of [pc, phone]) {
      const device = page === pc ? "desktop" : "phone";
      await text(page, copy.waitingAnswer).waitFor();
      await tasks(page).filter({ hasText: copy.exchangeTitle }).click();
      const dialog = page.getByRole("dialog");
      const rows = dialog.getByRole("listitem");
      const first = rows.first();
      await first.getByText(copy.waitingMessage, { exact: true }).waitFor();
      await first.getByText(control.status.admitted, { exact: true }).waitFor();
      expect(await dialog.innerText()).toContain(control.budgetUnlimited);
      const counter = control.countUnlimited.replace("{{used}}", "25");
      expect(await rows.filter({ hasText: counter }).count()).toBe(12);
      await first.locator("summary").click();
      await first.getByText(control.deadline, { exact: true }).waitFor();
      const deadline = await first.locator("time").getAttribute("datetime");
      expect(Date.parse(deadline ?? "")).toBeGreaterThan(Date.now());
      await capture(page, `${device}-unlimited-chain`);
      await button(page, control.older).click();
      await first.getByText(`${copy.askSection} 7`, { exact: true }).waitFor();
      expect(await rows.count()).toBe(12);
      await button(page, control.older).click();
      await first.getByText(`${copy.askSection} 1`, { exact: true }).waitFor();
      expect(await rows.count()).toBe(1);
      expect(await button(page, control.older).isDisabled()).toBe(true);
      await capture(page, `${device}-unlimited-history`);
      await button(page, control.showActive.replace("{{count}}", "1")).click();
      await first.getByText(copy.waitingMessage, { exact: true }).waitFor();
    }
    await phone
      .getByRole("dialog")
      .getByRole("button", { name: control.stop, exact: true })
      .first()
      .tap();
    await text(phone, copy.exchangeTitle).waitFor();
    await capture(phone, "phone-unlimited-stop");
    await button(phone, control.confirmStop).tap();
    await phone.getByRole("dialog").waitFor({ state: "hidden" });
    await pc
      .getByRole("dialog")
      .getByText(control.closed, { exact: true })
      .first()
      .waitFor();
    await pc.keyboard.press("Escape");
    for (const page of [pc, phone]) {
      await tasks(page).filter({ hasText: control.history }).waitFor();
      await tasks(page).click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByText(control.status.cancelled, { exact: true })
        .first()
        .waitFor();
      expect(
        await dialog.getByRole("button", { name: control.stop }).count(),
      ).toBe(0);
      await capture(
        page,
        page === pc ? "desktop-unlimited-closed" : "phone-unlimited-closed",
      );
      await button(page, control.close).click();
      // Stopping a long chain must keep its worker in the active chat list
      // even with automatic archiving enabled.
      await selectChat(page, copy.exchangeTitle);
      await text(page, copy.waitingMessage).waitFor();
    }
  } catch (error) {
    await capture(pc, "debug-unlimited-desktop");
    await capture(phone, "debug-unlimited-phone");
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 60000);

test("the first active task stays easy to find and stop across both history pages", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair();
  const pc = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const pages = [pc, phone];
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      page.setDefaultTimeout(9000);
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    const snapshot = host.latest.get("desktop")?.nodes.studio.snapshot?.plugins;
    const policy = snapshot?.["inf-control"];
    if (!isObject(snapshot?.settings) || !isObject(policy))
      throw Error("No control settings");
    const response = await host.request("desktop", "studio", {
      plugin: "inf-control",
      action: "configure",
      payload: {
        nodeId: "studio",
        scope: snapshot.settings.scope,
        epoch: policy.epoch,
        revision: policy.revision,
        limit: 16,
      },
    });
    expect(response).toHaveProperty("Ok");
    await send(phone, copy.queue);
    for (const page of pages) {
      await text(page, copy.queued).waitFor();
      await tasks(page)
        .filter({ hasText: control.active.replace("{{count}}", "1") })
        .filter({ hasText: copy.waitingTitle })
        .waitFor();
      await tasks(page).click();
      const dialog = page.getByRole("dialog");
      const rows = dialog.getByRole("listitem");
      await rows
        .first()
        .getByText(copy.waitingMessage, { exact: true })
        .waitFor();
      expect(await rows.count()).toBe(12);
      expect(
        await dialog
          .getByText(control.status.completed, { exact: true })
          .count(),
      ).toBe(11);
      await capture(
        page,
        page === pc ? "desktop-first-task" : "phone-first-task",
      );
      await button(page, control.older).click();
      const active = button(page, control.showActive.replace("{{count}}", "1"));
      await active.waitFor();
      expect(await rows.count()).toBe(1);
      expect(await rows.first().innerText()).toContain(`${copy.section} 1`);
      await capture(page, page === pc ? "desktop-history" : "phone-history");
      await active.click();
      await rows
        .first()
        .getByText(copy.waitingMessage, { exact: true })
        .waitFor();
      expect(await dialog.evaluate((node) => node.scrollTop)).toBe(0);
    }
    await phone
      .getByRole("dialog")
      .getByRole("button", { name: control.stop, exact: true })
      .first()
      .tap();
    await button(phone, control.confirmStop).tap();
    await phone.getByRole("dialog").waitFor({ state: "hidden" });
    await pc
      .getByRole("dialog")
      .getByText(control.closed, { exact: true })
      .first()
      .waitFor();
    await pc.keyboard.press("Escape");
    for (const page of pages)
      await tasks(page).filter({ hasText: control.history }).waitFor();

    // A client with a cached tool catalog can ask for task addresses in
    // its answer. Both pages must show the IDs accepted by reply.
    await send(phone, 'test:{"fallback":{"action":"tasks"}}');
    let taskIds: string[] | undefined;
    for (const page of pages) {
      const entries = page
        .locator("li code")
        .filter({ hasText: /^[0-9a-f]{32}$/ });
      await entries.first().waitFor();
      const ids = await entries.allTextContents();
      expect(new Set(ids).size).toBe(12);
      if (taskIds) expect(ids).toEqual(taskIds);
      taskIds = ids;
      expect(
        await page
          .locator("li code")
          .filter({ hasText: /^[0-9a-f]{64}$/ })
          .count(),
      ).toBe(0);
    }
  } catch (error) {
    await capture(pc, "debug-queue-desktop");
    await capture(phone, "debug-queue-phone");
    console.log((await phone.locator("body").innerText()).slice(-900));
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 60000);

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
    await button(phone, workbench.open).tap();
    for (const page of pages) {
      for (const branch of ["main", "design", "writing"])
        await page
          .locator("[data-worktree]")
          .getByTitle(branch, { exact: true })
          .first()
          .waitFor();
      await capture(
        page,
        page === pc ? "desktop-short-branches" : "phone-short-branches",
      );
    }
    await phone.setViewportSize({ width: 320, height: 680 });
    await capture(phone, "narrow-short-branches");
    await phone.setViewportSize({ width: 390, height: 844 });
    await selectChat(phone, copy.renamed);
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
          .getByText(control.countUnlimited.replace("{{used}}", "6"), {
            exact: false,
          })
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
      const picker = page
        .getByRole("combobox")
        .filter({ hasText: control.unlimited });
      await picker.waitFor();
      await capture(page, page === pc ? "desktop-policy" : "phone-policy");
      await picker.click();
      const options = page.getByRole("option");
      await options.last().waitFor();
      expect(await options.allTextContents()).toEqual([
        control.off,
        ...[4, 8, 16].map((n) => control.limit.replace("{{limit}}", String(n))),
        control.unlimited,
      ]);
      await capture(page, page === pc ? "desktop-options" : "phone-options");
      await page
        .getByRole("option", {
          name: control.limit.replace("{{limit}}", page === pc ? "8" : "16"),
        })
        .click();
    }
    // Applying a change on the computer invalidates the phone's older draft.
    await button(pc, control.apply).click();
    for (const page of pages) {
      await page
        .getByRole("combobox")
        .filter({ hasText: control.limit.replace("{{limit}}", "8") })
        .waitFor();
      await button(page, control.apply).waitFor({ state: "detached" });
    }
    await phone
      .getByRole("combobox")
      .filter({ hasText: control.limit.replace("{{limit}}", "8") })
      .tap();
    await phone.getByRole("option", { name: control.unlimited }).tap();
    await button(phone, control.apply).tap();
    for (const page of pages)
      await page
        .getByRole("combobox")
        .filter({ hasText: control.unlimited })
        .waitFor();
    await phone
      .getByRole("combobox")
      .filter({ hasText: control.unlimited })
      .tap();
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
