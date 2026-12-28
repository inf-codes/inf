import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright-core";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import store from "../../../plugins/plugins/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import trees from "../../../plugins/worktrees/locales/ru.json";
import {
  button,
  capture,
  composerBox,
  pair,
  selectChat,
  send,
  text,
} from "./fixtures/inf-control";

const topic = "review-accessibility-320-and-keyboard-navigation";
const badge = (page: Page, name: string) =>
  page.locator("[data-worktree]").getByTitle(name, { exact: true }).first();

async function open(page: Page) {
  await button(page, trees.open).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: trees.create }).waitFor();
  return dialog;
}

test("a lost confirmation reply stays recoverable after a real phone disconnect", async () => {
  const host = pair();
  const browser = await chromium.launch({ channel: "chrome" });
  const pc = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of [phone, pc]) {
      page.setDefaultTimeout(7500);
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await composerBox(pc).fill(copy.draft);
    const form = await open(phone);
    await form.getByLabel(trees.chat, { exact: true }).fill(copy.independent);
    await form.getByText("design", { exact: true }).click();
    await button(phone, trees.review).tap();
    await button(phone, trees.confirm).waitFor();
    await host.link("hold");
    await button(phone, trees.confirm).tap();
    await text(pc, copy.independent).waitFor();
    expect(host.stats.confirmations).toBe(1);
    await host.link("drop");
    await form.waitFor({ state: "detached" });
    await host.link("resume");
    await open(phone);
    expect(await button(phone, trees.checkResult).count()).toBe(1);
    expect(await button(phone, trees.confirm).count()).toBe(0);
    await capture(phone, "phone-recover");
    await button(phone, trees.checkResult).tap();
    await button(phone, trees.go).waitFor();
    await capture(phone, "phone-recovered");
    await button(phone, trees.go).tap();
    await text(phone, copy.independent).waitFor();
    expect(host.stats.confirmations).toBe(1);
    expect(host.stats.lookups).toBe(1);
    const lookup = host.stats.lastLookup;
    if (!lookup?.payload) throw Error("No lookup");
    expect(Object.keys(lookup.payload).sort()).toEqual([
      "address",
      "projectId",
      "receipt",
    ]);
    expect(await host.request("desktop", "studio", lookup)).toHaveProperty(
      "Err",
    );
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    expect(await pc.getByText(copy.independent, { exact: true }).count()).toBe(
      1,
    );
    await selectChat(phone, copy.original);
    await open(phone);
    expect(await button(phone, trees.checkResult).count()).toBe(0);
  } catch (error) {
    await capture(phone, "debug-reconnect");
    console.log((await phone.locator("body").innerText()).slice(-800));
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 60000);

test("independent Worktrees creates and reuses a branch, batches project badges and tracks external switches", async () => {
  const host = pair();
  const browser = await chromium.launch({ channel: "chrome" });
  const pc = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 940 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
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
    for (const page of pages) {
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await composerBox(pc).fill(copy.draft);
    await send(phone, copy.create);
    for (const page of pages) await text(page, copy.created).waitFor();
    const rows = pc.locator("[data-worktree]");
    await rows.nth(1).waitFor();
    expect(await rows.count()).toBe(2);
    expect(await rows.getByText("main", { exact: true }).count()).toBe(2);
    const { stats } = host;
    stats.stream.clear();
    const before = {
      desktop: stats.desktop,
      phone: stats.phone,
      git: await host.git("count"),
    };
    const began = performance.now();
    await send(phone, copy.stream);
    for (const page of pages) await text(page, copy.streamAnswer).waitFor();
    const after = {
      desktop: stats.desktop,
      phone: stats.phone,
      git: await host.git("count"),
    };
    console.log("Stream", {
      updates: stats.stream.size,
      before,
      after,
      elapsed: Math.round(performance.now() - began),
    });
    expect(stats.stream.size).toBeGreaterThanOrEqual(12);
    expect(after).toEqual(before);
    expect(stats.projects.every((size) => size === 1)).toBe(true);
    await host.git("switch");
    await badge(pc, "review/ui").waitFor({ timeout: 22000 });
    const timer = {
      desktop: stats.desktop,
      phone: stats.phone,
      git: await host.git("count"),
    };
    console.log("Scheduled refresh", timer);
    expect(timer.desktop).toBe(after.desktop + 1);
    expect(timer.phone).toBe(after.phone);
    expect(timer.git - after.git).toBe(2);
    await button(phone, workbench.open).tap();
    await badge(phone, "review/ui").waitFor();
    expect(await phone.locator("[data-worktree]").count()).toBe(2);
    expect(await host.git("count")).toBe(timer.git);
    console.log("Phone reopens", {
      phone: stats.phone,
      git: await host.git("count"),
    });
    await selectChat(phone, copy.renamed);

    const change = (id: string, action: "disable" | "enable") =>
      host.request("phone", "studio", {
        plugin: "plugins",
        action,
        payload: { id },
      });
    expect(await change("inf-control", "disable")).toHaveProperty("Ok");
    for (const page of pages) {
      const dialog = await open(page);
      const screen = page === pc ? "desktop" : "phone";
      await dialog
        .getByLabel(trees.chat, { exact: true })
        .fill(copy.independent);
      await capture(page, `${screen}-trees`);
      await dialog.getByRole("tab", { name: trees.create }).click();
      await dialog.getByLabel(trees.slug, { exact: true }).fill(topic);
      await button(page, trees.review).click();
      await button(page, trees.confirmNew).waitFor();
      await capture(page, `${screen}-create-tree`);
      if (page === phone) {
        await phone.setViewportSize({ width: 320, height: 680 });
        const body = phone.locator("[data-tree-review]");
        expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
        expect(
          await dialog
            .getByRole("heading")
            .evaluate((heading) => heading === document.activeElement),
        ).toBe(true);
        const footer = button(phone, trees.confirmNew);
        const visible = () =>
          footer.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= innerHeight;
          });
        expect(await visible()).toBe(true);
        await capture(phone, "narrow-create-tree");
        await phone.setViewportSize({ width: 320, height: 520 });
        expect(await visible()).toBe(true);
        expect(
          await body.evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        ).toBe(true);
        await body.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        expect(await visible()).toBe(true);
        expect(
          await body.evaluate(
            (element) =>
              element.scrollTop + element.clientHeight >=
              element.scrollHeight - 1,
          ),
        ).toBe(true);
        await phone.setViewportSize({ width: 390, height: 844 });
      }
    }
    await button(phone, trees.confirmNew).tap();
    await button(phone, trees.go).waitFor();
    await button(pc, trees.confirmNew).click();
    await text(pc, trees.changed).waitFor();
    expect(await button(pc, trees.checkResult).count()).toBe(0);
    await pc
      .getByRole("dialog")
      .getByRole("button", { name: trees.close, exact: true })
      .last()
      .click();
    await button(phone, trees.go).tap();
    await text(phone, copy.independent).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    const form = await open(pc);
    expect(await button(pc, trees.checkResult).count()).toBe(0);
    await form.getByLabel(trees.chat, { exact: true }).fill(copy.second);
    await form.getByText(`inf/${topic}`, { exact: true }).click();
    await button(pc, trees.review).click();
    await button(pc, trees.confirm).click();
    await button(pc, trees.go).waitFor();
    await form
      .getByRole("button", { name: trees.close, exact: true })
      .last()
      .click();
    await text(pc, copy.second).waitFor();
    await badge(pc, `inf/${topic}`).waitFor();
    expect(await pc.locator("[data-worktree]").count()).toBe(4);
    await capture(pc, "desktop-branches");
    await button(phone, workbench.open).tap();
    await badge(phone, `inf/${topic}`).waitFor();
    await capture(phone, "phone-branches");
    await phone.setViewportSize({ width: 320, height: 680 });
    await capture(phone, "narrow-branches");
    await phone
      .getByRole("dialog")
      .getByText(copy.second, { exact: true })
      .click({ button: "right" });
    const menu = phone.getByRole("menu");
    await menu.getByText(`inf/${topic}`, { exact: false }).waitFor();
    await capture(phone, "narrow-branch-details");
    await phone.keyboard.press("Escape");
    await phone.setViewportSize({ width: 390, height: 844 });
    await selectChat(phone, copy.renamed);
    expect(await change("worktrees", "disable")).toHaveProperty("Ok");
    await rows.first().waitFor({ state: "detached" });
    for (const page of pages)
      await button(page, trees.open).waitFor({ state: "detached" });
    expect(await change("inf-control", "enable")).toHaveProperty("Ok");
    await send(phone, copy.waiting);
    await text(pc, copy.waitingAnswer).waitFor();
    expect(await change("inf-control", "disable")).toHaveProperty("Ok");
    expect(await change("worktrees", "enable")).toHaveProperty("Ok");
    await badge(pc, `inf/${topic}`).waitFor();
    for (const page of pages) {
      await button(page, store.title).click();
      await page.getByRole("searchbox").fill("Worktrees");
      await page
        .getByRole("switch", { name: trees.title, checked: true })
        .waitFor();
      await capture(
        page,
        page === pc ? "desktop-trees-plugin" : "phone-trees-plugin",
      );
    }
    expect(errors).toEqual([]);
  } catch (error) {
    for (const page of pages) {
      if (page.isClosed()) continue;
      await capture(
        page,
        page === pc ? "debug-worktrees-desktop" : "debug-worktrees-phone",
      );
      console.log((await page.locator("body").innerText()).slice(-800));
    }
    console.log(errors);
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 120000);
