import { expect, test } from "bun:test";
import { isObject, type Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import ru from "../../../plugins/chat-list/locales/ru.json";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import {
  button,
  capture,
  composerBox,
  pair,
  selectChat,
} from "./fixtures/inf-control";

const sidebar = (page: Page) =>
  page.getByRole("region", { name: ru.chats, exact: true });
const chat = (page: Page, title: string) =>
  sidebar(page)
    .locator("button[aria-keyshortcuts]")
    .filter({
      has: page.getByText(title, { exact: true }),
    });
const actions = (page: Page, title: string, node = "studio") =>
  button(
    page,
    ru.actions.replace("{{title}}", title).replace("{{node}}", node),
  );
const group = (page: Page, title: string) =>
  sidebar(page).getByRole("button", { name: title, exact: true });
const item = (page: Page, label: string) =>
  page.getByRole("menuitem", { name: label, exact: true });

async function settle(page: Page) {
  await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
  });
}

async function change(page: Page, title: string, action: string) {
  await actions(page, title).click();
  await item(page, action).click();
  await page.getByRole("menu").waitFor({ state: "hidden" });
}

async function checkPin(page: Page, title: string) {
  const panel = sidebar(page);
  await panel.getByRole("heading", { name: ru.pinned }).waitFor();
  await panel
    .locator("button[aria-keyshortcuts]")
    .first()
    .getByText(title, { exact: true })
    .waitFor();
  expect(await chat(page, title).count()).toBe(1);
  expect(
    await panel.locator("button[aria-keyshortcuts]").first().innerText(),
  ).toContain(title);
}

async function testOwner(host: ReturnType<typeof pair>) {
  async function call(plugin: string, action: string, payload: Json) {
    const reply = await host.request("desktop", "studio", {
      plugin,
      action,
      payload,
    });
    if ("Err" in reply) throw Error(`${plugin}.${action} failed: ${reply.Err}`);
    return reply.Ok;
  }
  const snapshot = host.latest.get("desktop")?.nodes.studio.snapshot?.plugins;
  const original = Array.isArray(snapshot?.chats) && snapshot.chats[0];
  const plugin = isObject(snapshot?.plugins) && snapshot.plugins.worktrees;
  if (!isObject(original) || !isObject(plugin) || !isObject(snapshot?.settings))
    throw Error("Missing test owner");
  const { id, projectId } = original;
  const { writer, revision } = plugin;
  const address = {
    nodeId: "studio",
    scope: snapshot.settings.scope,
    writer,
    revision,
  };
  const source = { address, projectId };
  const trees = await call("worktrees", "list", source);
  if (!isObject(trees) || !Array.isArray(trees.trees))
    throw Error("Missing test trees");
  const choices = trees.trees.filter(isObject);
  async function add(title: string, ref: string) {
    const choice = ref.startsWith("new:")
      ? ref
      : choices.find((tree) => tree.branch === ref)?.id;
    if (!choice) throw Error("Unknown branch");
    const review = await call("worktrees", "preview", {
      ...source,
      choice,
      title,
    });
    if (!isObject(review)) throw Error("Missing preview");
    await call("worktrees", "confirm", { ...source, proof: review.proof });
    return review.chatId;
  }

  return { id, call, add };
}

// Only the native IPC boundary is substituted. Git, the owner database,
// encrypted relay and both clients run independently of installed apps.
test("project groups, Git search and existing pins stay in sync on desktop and phone", async () => {
  const host = pair();
  const browser = await chromium.launch({ channel: "chrome" });
  const pc = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 1250, height: 790 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const pages = [pc, phone];
  const errors: string[] = [];
  const profile = "Настройки профиля";
  const design = "Проверка формы";
  const branch = "inf/account-profile";
  const folder = "atlas-inf-account-profile";

  try {
    for (const page of pages) {
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(7500);
    }
    await pc.addInitScript(() =>
      localStorage.setItem("inf.codes.chat-list.width", "238"),
    );
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    await chat(pc, copy.original).waitFor();
    await button(phone, workbench.open).tap();
    const { call, id, add } = await testOwner(host);
    await call("chats", "rename", { id, title: copy.renamed });
    await call("chats", "pin", { id, pinned: true });
    await checkPin(pc, copy.renamed);
    await pc.reload();
    await checkPin(pc, copy.renamed);
    await change(phone, copy.renamed, ru.archive);
    for (const page of pages) {
      await sidebar(page).getByText(ru.emptyList).waitFor();
      expect(await sidebar(page).locator(".ui-empty").count()).toBe(0);
      await capture(
        page,
        page === pc ? "desktop-238-empty" : "phone-390-empty",
      );
    }
    expect(
      await pc
        .locator(".workspace-sidebar")
        .evaluate((el) => el.getBoundingClientRect().width),
    ).toBe(238);
    await group(pc, ru.archiveTab).click();
    await checkPin(pc, copy.renamed);
    await change(pc, copy.renamed, ru.restore);
    await sidebar(pc).getByText(ru.emptyArchive).waitFor();
    await group(pc, ru.archiveTab).click();
    for (const page of pages) await checkPin(page, copy.renamed);

    const past = await add("Проверка ссылок", "main");
    await call("chats", "archive", { id: past, archived: true });
    await add("Текст объявления", "writing");
    await add(design, "design");
    await add(profile, "new:account-profile");
    await add("Сборка приложения", "main");
    await selectChat(pc, profile);
    await composerBox(pc).fill(copy.draft);
    for (const page of pages) {
      await chat(page, profile).getByTitle(branch, { exact: true }).waitFor();
      await chat(page, design).getByTitle("design", { exact: true }).waitFor();
      await chat(page, copy.renamed)
        .getByTitle("main", { exact: true })
        .waitFor();
      await group(page, copy.designProject).waitFor();
      await capture(
        page,
        page === pc ? "desktop-238-projects" : "phone-390-projects",
      );
    }
    await phone.setViewportSize({ width: 320, height: 680 });
    await capture(phone, "phone-320-projects");

    for (const page of pages) {
      const more = actions(page, profile);
      const row = chat(page, profile);
      await more.click();
      const menu = page.getByRole("menu");
      await menu.getByText(branch, { exact: false }).waitFor();
      expect(await menu.innerText()).toContain(folder);
      await capture(page, page === pc ? "desktop-238-menu" : "phone-320-menu");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await more.and(page.locator(":focus")).waitFor();
      await row.press("Shift+F10");
      await menu.getByText(folder, { exact: false }).waitFor();
      expect(await menu.innerText()).toContain(branch);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await row.and(page.locator(":focus")).waitFor();
      await group(page, copy.project).click();
      await row.waitFor({ state: "detached" });
      await checkPin(page, copy.renamed);
      expect(await chat(page, design).count()).toBe(1);
    }
    await capture(pc, "desktop-238-folded");
    await group(phone, ru.search).tap();
    const mobileSearch = sidebar(phone).getByRole("searchbox");
    await mobileSearch.fill(branch);
    await chat(phone, profile).getByTitle(branch, { exact: true }).waitFor();
    await mobileSearch.press("Escape");
    await group(phone, ru.search).and(phone.locator(":focus")).waitFor();
    expect(await group(phone, copy.project).getAttribute("aria-expanded")).toBe(
      "false",
    );
    await change(phone, copy.renamed, ru.unpin);
    for (const page of pages) {
      await chat(page, profile).waitFor();
      expect(await sidebar(page).getByText(ru.pinned).count()).toBe(0);
      expect(await chat(page, copy.renamed).count()).toBe(1);
    }
    await change(pc, copy.renamed, ru.pin);
    for (const page of pages) await checkPin(page, copy.renamed);
    await group(pc, copy.project).click();
    for (const page of pages) {
      await group(page, ru.search).click();
      await sidebar(page).getByRole("searchbox").fill(copy.project);
      await group(page, copy.project).click();
      await group(page, copy.designProject).click();
      await checkPin(page, copy.renamed);
      expect(await chat(page, profile).count()).toBe(0);
    }
    await change(phone, copy.renamed, ru.unpin);
    for (const page of pages) {
      await sidebar(page).getByText(ru.pinned).waitFor({ state: "hidden" });
      await chat(page, copy.renamed).waitFor();
      expect(await chat(page, copy.renamed).count()).toBe(1);
      expect(
        await group(page, copy.project).getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        await group(page, copy.designProject).getAttribute("aria-expanded"),
      ).toBe("false");
      await capture(
        page,
        page === pc ? "desktop-238-search-unpin" : "phone-320-search-unpin",
      );
    }
    await change(pc, copy.renamed, ru.pin);
    for (const page of pages) {
      await checkPin(page, copy.renamed);
      await sidebar(page).getByRole("searchbox").press("Escape");
      expect(
        await group(page, copy.project).getAttribute("aria-expanded"),
      ).toBe(page === pc ? "false" : "true");
      expect(
        await group(page, copy.designProject).getAttribute("aria-expanded"),
      ).toBe("true");
    }
    await group(pc, ru.search).click();
    const input = sidebar(pc).getByRole("searchbox");
    await input.and(pc.locator(":focus")).waitFor();
    await input.fill("a");
    await chat(pc, profile).getByTitle(folder, { exact: true }).waitFor();
    await settle(pc);
    const calls = host.stats.desktop;
    for (const query of ["at", "atlas-inf", folder, branch.toUpperCase()]) {
      await input.fill(query);
      await chat(pc, profile).getByTitle(branch, { exact: true }).waitFor();
      expect(await chat(pc, profile).count()).toBe(1);
    }
    expect(host.stats.desktop).toBe(calls);
    await capture(pc, "desktop-238-copy-search");
    await input.fill("main");
    await checkPin(pc, copy.renamed);
    expect(await chat(pc, profile).count()).toBe(0);
    await input.fill("review/ui");
    await sidebar(pc).getByText(ru.noResults).waitFor();
    await capture(pc, "desktop-238-no-match");
    const before = await host.git("count");
    await host.git("switch");
    await pc.evaluate(() => window.dispatchEvent(new Event("focus")));
    await chat(pc, copy.renamed)
      .getByTitle("review/ui", { exact: true })
      .waitFor();
    await checkPin(pc, copy.renamed);
    expect(await host.git("count")).toBe(before + 2);
    await input.press("Escape");
    await group(pc, ru.search).and(pc.locator(":focus")).waitFor();
    expect(await group(pc, copy.project).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(await chat(pc, profile).count()).toBe(0);
    await checkPin(pc, copy.renamed);

    await host.link("drop");
    await chat(phone, copy.renamed).getByText(ru.offline).waitFor();
    expect(await actions(phone, copy.renamed).isDisabled()).toBe(true);
    expect(await sidebar(phone).locator("[data-worktree]").count()).toBe(0);
    await capture(phone, "phone-320-offline");
    await host.link("resume");
    await chat(phone, copy.renamed)
      .getByTitle("review/ui", { exact: true })
      .waitFor();
    for (const id of ["inf-control", "worktrees"])
      await call("plugins", "disable", { id });
    for (const page of pages) {
      await sidebar(page)
        .locator("[data-worktree]")
        .first()
        .waitFor({ state: "detached" });
      await checkPin(page, copy.renamed);
    }
    await group(pc, copy.project).click();
    await chat(pc, profile).waitFor();
    const disabled = host.stats.desktop;
    await group(pc, ru.search).click();
    await input.fill("review/ui");
    await sidebar(pc).getByText(ru.noResults).waitFor();
    await input.fill(copy.project);
    await checkPin(pc, copy.renamed);
    await input.press("Escape");
    expect(host.stats.desktop).toBe(disabled);
    await capture(pc, "desktop-238-plugins-off");
    await change(phone, design, ru.pin);
    await checkPin(pc, design);
    await change(pc, design, ru.archive);
    await chat(phone, design).waitFor({ state: "detached" });
    await group(phone, ru.archiveTab).tap();
    await checkPin(phone, design);
    await change(phone, design, ru.restore);
    await checkPin(pc, design);
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    expect(await chat(pc, profile).getAttribute("aria-current")).toBe("true");
    expect(errors).toEqual([]);
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);

// Populate the owner before opening a page. The only visible project is
// the main checkout, with a different project ID from the last row.
test("a cold search reaches unseen copies without polling on keystrokes or a hidden list", async () => {
  const host = pair();
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    locale: "ru-RU",
    reducedMotion: "reduce",
    viewport: { width: 1130, height: 610 },
  });
  const title =
    "Подготовить длинное описание изменений и проверить переносы на всех устройствах";
  try {
    page.setDefaultTimeout(7500);
    // Keep the phone's drawer closed while seeding its owner.
    const phone = await browser.newPage({
      viewport: { width: 320, height: 680 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    phone.setDefaultTimeout(7500);
    await host.attach(phone, "phone");
    const { call, id, add } = await testOwner(host);
    await call("chats", "pin", { id, pinned: true });
    await add(title, "new:accessibility");
    for (let i = 1; i <= 40; i++) await add(`Макет ${i}`, "main");
    await page.addInitScript(() => {
      localStorage.setItem("inf.codes.chat-list.width", "238");
      localStorage.setItem("inf.codes.theme", "light");
    });
    await host.attach(page, "desktop");
    await checkPin(page, copy.original);
    await chat(page, "Макет 40").getByTitle("main", { exact: true }).waitFor();
    expect(await chat(page, title).count()).toBe(0);
    expect(host.stats.projects).toEqual([1]);
    const project = group(page, copy.project);
    await project.click();
    await checkPin(page, copy.original);
    await group(page, ru.search).click();
    const search = sidebar(page).getByRole("searchbox");
    await search.fill("/");
    const branch = "inf/accessibility";
    const folder = "atlas-inf-accessibility";
    await chat(page, title).getByTitle(branch, { exact: true }).waitFor();
    await settle(page);
    expect(host.stats.projects).toEqual([1, 2]);
    for (const query of ["/a", branch, folder, "?", folder]) {
      await search.fill(query);
      if (query === "?") await sidebar(page).getByText(ru.noResults).waitFor();
      else
        await chat(page, title).getByTitle(folder, { exact: true }).waitFor();
    }
    await settle(page);
    expect(host.stats.projects).toEqual([1, 2]);
    await capture(page, "desktop-238-cold-search");
    const calls = host.stats.desktop;
    await button(page, workbench.hide).evaluate((button) => {
      if (!(button instanceof HTMLButtonElement))
        throw Error("Missing sidebar toggle");
      button.click();
      queueMicrotask(() => window.dispatchEvent(new Event("focus")));
    });
    await sidebar(page).waitFor({ state: "hidden" });
    await settle(page);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await settle(page);
    expect(host.stats.desktop).toBe(calls);
    await button(page, workbench.open).click();
    await chat(page, title).getByTitle(branch, { exact: true }).waitFor();
    await search.press("Escape");
    expect(await project.getAttribute("aria-expanded")).toBe("false");
    await checkPin(page, copy.original);
    await project.click();
    await chat(page, "Макет 40").waitFor();
    await page.evaluate(
      () => (document.documentElement.style.fontSize = "21px"),
    );
    const viewport = sidebar(page).locator("[data-chat-viewport]");
    await settle(page);
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const last = chat(page, title);
    await last.getByTitle(folder, { exact: true }).waitFor();
    await settle(page);
    const lastRect = await last.boundingBox();
    const archiveRect = await group(page, ru.archiveTab).boundingBox();
    if (!lastRect || !archiveRect) throw Error("Missing last row or archive");
    expect(lastRect.y + lastRect.height).toBeLessThanOrEqual(archiveRect.y);
    expect(
      await viewport.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBe(0);
    expect(await sidebar(page).getByRole("listitem").count()).toBeLessThan(30);
    await capture(page, "desktop-238-large-text-end");
    await actions(page, title).press("Enter");
    await item(page, ru.pin).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    await actions(page, title).and(page.locator(":focus")).waitFor();
    await group(page, ru.search).click();
    await search.fill("/");
    await chat(page, title).waitFor();
    await search.press("Escape");
    await chat(page, title).waitFor();
    await settle(page);
    const after = await last.boundingBox();
    expect(Math.abs((after?.y ?? 0) - lastRect.y)).toBeLessThan(3);

    await change(page, title, ru.pin);
    const focused = viewport.locator("button[aria-keyshortcuts]:focus");
    await focused.waitFor();
    expect(await focused.innerText()).toMatch(/Макет [12]\b/);
    expect(
      await viewport.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
      ),
    ).toBeLessThan(3);
    await viewport.evaluate((el) => {
      el.scrollTop = 0;
    });
    await checkPin(page, title);
    await project.click();
    await change(page, title, ru.unpin);
    await chat(page, "Макет 40").waitFor();
    await viewport.locator("button:focus").waitFor();
    await change(page, "Макет 40", ru.archive);
    await chat(page, "Макет 39").and(page.locator(":focus")).waitFor();

    await button(phone, workbench.open).tap();
    await sidebar(phone)
      .getByRole("button", { name: new RegExp(ru.filters) })
      .tap();
    await phone.getByRole("combobox", { name: ru.computer }).tap();
    await phone.getByRole("option", { name: copy.computer, exact: true }).tap();
    await button(phone, ru.closeFilters).tap();
    await phone.evaluate(
      () => (document.documentElement.style.fontSize = "21px"),
    );
    const mobileList = sidebar(phone).locator("[data-chat-viewport]");
    await settle(phone);
    await mobileList.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    async function checkLast() {
      await chat(phone, title).getByTitle(branch, { exact: true }).waitFor();
      await settle(phone);
      expect(
        await mobileList.evaluate(
          (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
        ),
      ).toBeLessThan(12);
      await group(
        phone,
        ru.clearDevice.replace("{{name}}", copy.computer),
      ).waitFor();
    }
    await checkLast();
    await group(phone, ru.archiveTab).tap();
    await chat(phone, "Макет 40").waitFor();
    await group(phone, ru.archiveTab).tap();
    await checkLast();
    await button(phone, workbench.close).tap();
    await sidebar(phone).waitFor({ state: "hidden" });
    await button(phone, workbench.open).tap();
    await checkLast();
    await capture(phone, "phone-320-large-text-end");
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);
