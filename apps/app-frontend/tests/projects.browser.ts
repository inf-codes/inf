import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Locator, type Page } from "playwright-core";

async function fixture(page: Page, locale = "ru", extra = 0) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "projects")
            .replace(localeMarker, locale),
        })
      : route.abort(),
  );
  const projects = Array.from({ length: extra }, (_, index) => {
    const suffix = String(index + 1).padStart(4, "0");
    const area =
      index % 8 && index !== extra - 2
        ? "web"
        : "platform/services/notifications";
    return {
      id: (index + 1).toString(16).padStart(32, "0"),
      name:
        index === extra - 1
          ? "Zulu"
          : index === 1200
            ? "Reporting and reconciliation for all active warehouses"
            : `Dashboard ${suffix}`,
      path: `/work/${area}/dashboard-${suffix}`,
    };
  });
  await page.addInitScript((projects) => {
    const folders = {
      laptop: [{ id: "p", name: "Local", path: "/work/local" }, ...projects],
      server: [
        { id: "p", name: "Remote", path: `/work/${"long".repeat(32)}` },
        ...projects.map((row) => ({ ...row, path: `/srv${row.path}` })),
      ],
    };
    for (const list of Object.values(folders)) {
      if (new TextEncoder().encode(JSON.stringify(list)).length > 512 * 1024)
        throw Error("Oversized projects reply");
    }
    let revision = 0;
    let group = "a";
    let holdList = false;
    let online = true;
    let loseReply = false;
    const publish = () => {
      revision++;
      const machine = (id: keyof typeof folders) => ({
        online: id !== "server" || online,
        snapshot: {
          revision,
          plugins: {
            // Only a peer publishes the scope, as with a legacy project owner.
            ...(id === "server"
              ? { settings: { scope: group.repeat(64), themes: {} } }
              : {}),
            chats: [
              {
                id: "shared",
                title: `Plan on ${id}`,
                projectId: "p",
                updatedAt: 2,
                archived: false,
              },
              {
                id: "old",
                title: `Past on ${id}`,
                projectId: "p",
                updatedAt: 1,
                archived: true,
              },
            ],
            projects: folders[id].map(({ id, name }) => ({ id, name })),
          },
        },
      });
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: { laptop: machine("laptop"), server: machine("server") },
        },
      });
    };
    window.addEventListener("fixture-disconnect", () => {
      online = !online;
      publish();
    });
    window.addEventListener("fixture-group", () => {
      group = group === "a" ? "b" : "a";
      folders.laptop[0].path = group === "a" ? "/work/local" : "/other/local";
      publish();
    });
    window.addEventListener("fixture-hold-list", () => {
      holdList = true;
    });
    window.addEventListener("fixture-relocate", () => {
      const last = folders.laptop.at(-1);
      if (!last) throw Error("Missing project");
      last.name = "Zulu workspace";
      last.path += `/${"documentation/".repeat(7)}build`;
      publish();
    });
    window.addEventListener("fixture-rename", () => {
      folders.server[0].name = "Updated";
      publish();
    });
    window.addEventListener("fixture-unknown", () => {
      loseReply = true;
    });
    const writes: string[] = [];
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        const reply = (Ok: Json) =>
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        if (action.plugin !== "projects") return reply(null);
        if (target !== "server" && target !== "laptop")
          throw Error("Unexpected machine");
        const rows = folders[target];
        if (action.action === "list") {
          if (!holdList) return reply(rows);
          holdList = false;
          const previous = structuredClone(rows);
          window.addEventListener(
            "fixture-release-list",
            () => reply(previous),
            { once: true },
          );
          return;
        }
        const payload = action.payload as {
          id: string;
          path: string;
          name: string;
        };
        writes.push(`${target}.${action.action}.${payload.id ?? payload.path}`);
        document.body.dataset.projectWrites = JSON.stringify(writes);
        if (loseReply) {
          loseReply = false;
          window.__infReceive?.({
            type: "response",
            id,
            result: { Err: "outcome_unknown" },
          });
          return;
        }
        if (action.action === "create") {
          const existing = rows.find((row) => row.path === payload.path);
          if (existing) return reply({ id: existing.id, name: existing.name });
          const created = { id: "new", name: payload.name };
          rows.unshift({ ...created, path: payload.path });
          reply(created);
        } else {
          const index = rows.findIndex((row) => row.id === payload.id);
          if (index < 0) throw Error("Unexpected project");
          if (action.action === "rename") {
            rows[index].name = payload.name;
            reply({ id: payload.id, name: payload.name });
          } else if (action.action === "delete") {
            rows.splice(index, 1);
            reply(true);
          } else throw Error("Unexpected operation");
        }
        publish();
      },
    };
  }, projects);
  await page.goto(appOrigin);
}

test("the project menu keeps the bottom visible when folder paths arrive during opening", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(4500);
    await fixture(page, "en", 250);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-hold-list")),
    );
    await page.getByRole("button", { name: /^Choose a project/ }).tap();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitemradio", { name: "Local" }).waitFor();
    await menu.evaluate(async (box) => {
      box.scrollTop = box.scrollHeight;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      window.dispatchEvent(new Event("fixture-release-list"));
    });
    await menu.getByText("/work/web/dashboard-0250").waitFor();
    expect(await bottomGap(menu)).toBeLessThanOrEqual(1);
    expect(await menu.getByRole("menuitemradio").count()).toBeLessThan(80);
    await menu.evaluate(async (box) => {
      box.scrollTop = box.scrollHeight / 2;
      for (let frame = 0; frame < 3; frame++)
        await new Promise(requestAnimationFrame);
      box.scrollTop = box.scrollHeight;
    });
    await checkLongerPath(menu);
  } finally {
    await browser.close();
  }
}, 12000);

function bottomGap(viewport: Locator) {
  return viewport.evaluate(async (box) => {
    for (let frame = 0; frame < 3; frame++)
      await new Promise(requestAnimationFrame);
    return box.scrollHeight - box.clientHeight - box.scrollTop;
  });
}

async function checkLongerPath(viewport: Locator) {
  await viewport.getByText("Zulu", { exact: true }).waitFor();
  expect(await bottomGap(viewport)).toBeLessThanOrEqual(1);
  await viewport.evaluate(() =>
    window.dispatchEvent(new Event("fixture-relocate")),
  );
  await viewport.getByText(/documentation\/build$/).waitFor();
  expect(await bottomGap(viewport)).toBeLessThanOrEqual(1);
}

test("reusing project and chat IDs in another group clears local paths, filters and pending actions", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 760 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    await fixture(page, "en", 250);
    const changeGroup = () =>
      page.evaluate(() => window.dispatchEvent(new Event("fixture-group")));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const picker = page.getByRole("button", { name: /^Choose a project/ });
    const menu = page.getByRole("menu");
    const dialog = page.getByRole("dialog");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-hold-list")),
    );
    await picker.press("Enter");
    await menu.getByRole("menuitemradio", { name: "Local" }).waitFor();
    await changeGroup();
    await menu.waitFor({ state: "detached" });
    await picker.press("Enter");
    await page.getByText("/other/local").waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-release-list")),
    );
    expect(await page.getByText("/work/local").count()).toBe(0);
    await menu.locator('[role="menuitemradio"]:focus').waitFor();
    await page.keyboard.press("End");
    await menu
      .getByRole("menuitem", { name: "Add project" })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("Enter");
    await dialog.getByRole("textbox").first().fill("/other/private");
    await changeGroup();
    await dialog.waitFor({ state: "detached" });

    await button("All projects, Chat filters").click();
    const filter = page.getByRole("combobox", { name: "Filter by project" });
    await filter.press("Enter");
    const list = page.getByRole("listbox");
    await list.waitFor();
    await list.locator('[role="option"]:focus').waitFor();
    await page.keyboard.press("End");
    await list
      .getByRole("option", { name: "Zulu · server" })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    const search = page.getByRole("searchbox", { name: "Search chats" });
    await button("Search chats").click();
    await search.fill("Private project query");
    await changeGroup();
    await search.waitFor({ state: "detached" });
    await button("Search chats").click();
    expect(await search.inputValue()).toBe("");
    await button("All projects, Chat filters").click();
    expect(await filter.innerText()).toBe("All projects");
    await page.keyboard.press("Escape");

    await button("Settings").click();
    await button("Projects").click();
    await page.getByText("/other/local").waitFor();
    await button('Rename project "Local"').click();
    const name = dialog.getByRole("textbox", { name: "Project name" });
    await name.fill("Private rename");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-rename")),
    );
    expect(await name.inputValue()).toBe("Private rename");
    await changeGroup();
    await page.getByText("/work/local").waitFor();
    await dialog.waitFor({ state: "detached" });
    expect(await page.getByText("/other/local").count()).toBe(0);
    await button('Delete project "Local"').click();
    await dialog.waitFor();
    await changeGroup();
    await page.getByText("/other/local").waitFor();
    await dialog.waitFor({ state: "detached" });
    expect(
      await page.evaluate(() => document.body.dataset.projectWrites),
    ).toBeUndefined();
    await button('Rename project "Local"').press("Enter");
    await name.fill("Fresh");
    await name.press("Enter");
    await button('Rename project "Fresh"').waitFor();
    expect(await page.evaluate(() => document.body.dataset.projectWrites)).toBe(
      JSON.stringify(["laptop.rename.p"]),
    );
  } finally {
    await browser.close();
  }
}, 20000);

test("project search keeps a prefix across updates but forgets it on dismissal or blur", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 760 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    await fixture(page, "en", 2000);
    await page.getByRole("button", { name: "Chat filters" }).click();
    const project = page.getByRole("combobox", { name: "Filter by project" });
    const device = page.getByRole("combobox", { name: "Filter by device" });
    const list = page.getByRole("listbox");
    const focused = list.locator('[role="option"]:focus');

    await project.press("Enter");
    await focused.waitFor();
    await page.keyboard.type("dashboard 1");
    await focused.filter({ hasText: "Dashboard 1000" }).waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-rename")),
    );
    await page.keyboard.type("234");
    await focused.filter({ hasText: "Dashboard 1234" }).waitFor();
    await page.keyboard.press("Enter");
    await project.and(page.locator(":focus")).waitFor();

    await project.click();
    await focused.filter({ hasText: "Dashboard 1234" }).waitFor();
    await page.keyboard.type("zulu");
    await focused.filter({ hasText: "Zulu" }).waitFor();
    await page.keyboard.press("Escape");
    await project.and(page.locator(":focus")).waitFor();
    await project.click();
    await focused.filter({ hasText: "Dashboard 1234" }).waitFor();
    await page.keyboard.type("reporting");
    await focused.filter({ hasText: "Reporting" }).waitFor();
    await page.keyboard.press("Escape");
    await project.and(page.locator(":focus")).waitFor();

    await page.keyboard.type("reporting");
    expect(await project.innerText()).toContain("Reporting");
    await device.focus();
    await project.focus();
    await page.keyboard.type("zulu");
    expect(await project.innerText()).toContain("Zulu");
  } finally {
    await browser.close();
  }
}, 15000);

test("the project menu and device filter navigate beyond the mounted rows", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 760 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page, "en", 2000);
    const picker = page.getByRole("button", { name: /^Choose a project/ });
    const menu = page.getByRole("menu");
    const draft = page.locator("[data-chat-composer] textarea");
    await draft.fill("Keep the draft");
    await picker.press("Enter");
    await menu.getByText("/work/local").waitFor();
    expect(await menu.getByRole("menuitemradio").count()).toBeLessThan(80);
    await page.keyboard.press("End");
    await menu.getByText("Add project").and(page.locator(":focus")).waitFor();
    await page.keyboard.press("ArrowUp");
    const last = menu.getByRole("menuitemradio", { name: /^Zulu/ });
    await last.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Home");
    await page.keyboard.press("z");
    await last.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Enter");
    await picker.and(page.locator(":focus")).waitFor();
    expect(await picker.innerText()).toContain("Zulu");
    expect(await draft.inputValue()).toBe("Keep the draft");

    await page.getByRole("button", { name: "Chat filters" }).click();
    const project = page.getByRole("combobox", { name: "Filter by project" });
    await project.press("Enter");
    const list = page.getByRole("listbox");
    await list.waitFor();
    expect(await list.getByRole("option").count()).toBeLessThan(80);
    const width = await list.evaluate((el) => el.clientWidth);
    const hovered = list.getByRole("option", { name: "No project" });
    await hovered.hover();
    await hovered.and(page.locator(":focus")).waitFor();
    for (let i = 0; i < 25; i++) await page.keyboard.press("ArrowDown");
    const active = list.locator('[aria-posinset="27"]:focus');
    await active.waitFor();
    expect(
      await active.evaluate(async (row) => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        const layer = row
          .closest('[role="listbox"]')
          ?.querySelector("[data-menu-highlight]");
        if (!layer) return false;
        const top = row.getBoundingClientRect().top;
        return Math.abs(layer.getBoundingClientRect().top - top) <= 1;
      }),
    ).toBe(true);
    await page.keyboard.type("reporting and");
    await list
      .getByRole("option", { name: /^Reporting .*laptop$/ })
      .and(page.locator(":focus"))
      .waitFor();
    expect(await list.evaluate((el) => el.clientWidth)).toBe(width);
    await page.keyboard.press("End");
    const remote = list.getByRole("option", { name: "Zulu · server" });
    await remote.and(page.locator(":focus")).waitFor();
    expect(await remote.getAttribute("aria-setsize")).toBe("4004");
    await page.keyboard.press("Enter");
    await project.and(page.locator(":focus")).waitFor();
    expect(await project.innerText()).toContain("Zulu · server");
    await project.press("Enter");
    await remote.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    expect(await project.innerText()).toContain("Zulu · laptop");
    await page.getByRole("combobox", { name: "Filter by device" }).click();
    await page.getByRole("option", { name: "server", exact: true }).click();
    expect(await project.innerText()).toBe("All projects");
    await project.press("z");
    expect(await project.innerText()).toContain("Zulu");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test("long project settings keep the phone viewport, edit focus and node ownership", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "no-preference",
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page, "en", 2000);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Settings").tap();
    await page.getByRole("combobox", { name: "Settings section" }).tap();
    await page.getByRole("option", { name: "Projects" }).tap();
    await page.getByText("/work/local").waitFor();
    const list = page.getByRole("main").getByRole("list");
    expect(await list.getByRole("listitem").count()).toBeLessThan(80);
    const scroll = page.locator("[data-list-viewport]");
    await button("Add project").focus();
    // The entrance animation must not change the scroll range after the
    // virtualizer measures the page. Unseen rows grow as their paths wrap.
    await scroll.evaluate(async (box) => {
      const opening = box.firstElementChild?.getAnimations() ?? [];
      await Promise.all(opening.map((animation) => animation.finished));
      box.scrollTop = box.scrollHeight;
    });
    expect(await bottomGap(scroll)).toBeLessThanOrEqual(1);
    const rename = button('Rename project "Zulu"');
    await rename.waitFor();
    await page.keyboard.press("Tab");
    await button('Rename project "Local"')
      .and(page.locator(":focus"))
      .waitFor();
    await button('Delete project "Local"').focus();
    await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await rename.waitFor();
    await page.keyboard.press("Tab");
    await button('Rename project "Dashboard 0001"')
      .and(page.locator(":focus"))
      .waitFor();
    await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await rename.waitFor();
    expect(
      await scroll.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await checkLongerPath(scroll);
    await button('Rename project "Zulu workspace"').tap();
    await page.getByRole("textbox", { name: "Project name" }).fill("Atlas");
    await button("Save").tap();
    const updated = button('Rename project "Atlas"');
    await updated.and(page.locator(":focus")).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await updated.press("Tab");
    await button('Delete project "Atlas"')
      .and(page.locator(":focus"))
      .waitFor();
    await updated.focus();
    await scroll.evaluate((el) => el.scrollTo(0, 0));
    await button('Delete project "Local"').waitFor();
    await page.keyboard.press("Shift+Tab");
    await button('Delete project "Dashboard 1999"')
      .and(page.locator(":focus"))
      .waitFor();
    await scroll.evaluate((el) => el.scrollTo(0, 0));
    await page.getByRole("combobox", { name: "Computer" }).tap();
    await page.getByRole("option", { name: "server", exact: true }).tap();
    await page.getByText(/^\/work\/long/).waitFor();
    await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await rename.waitFor();
    await page.getByText("/srv/work/web/dashboard-2000").waitFor();
    expect(await updated.count()).toBe(0);
    expect(await list.getByRole("listitem").count()).toBeLessThan(80);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test("chat filters bind projects to their device and stay accessible in the archive", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await fixture(page, "en");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Chats").tap();
    const list = page.getByRole("region", { name: "Chats", exact: true });
    const header = list.locator("header");
    const search = header.getByRole("searchbox");
    const filters = header.getByRole("button", { name: /, Chat filters$/ });
    const archive = button("Archive");
    const popup = page.getByRole("dialog", { name: "Chat filters" });
    const device = popup.getByRole("combobox", { name: "Filter by device" });
    const project = popup.getByRole("combobox", { name: "Filter by project" });
    const choose = async (name: string) => {
      await page.getByRole("option", { name, exact: true }).tap();
      await page.getByRole("listbox").waitFor({ state: "hidden" });
    };
    const local = list.getByText("Plan on laptop", { exact: true });
    const remote = list.getByText("Plan on server", { exact: true });
    await filters.tap();
    await device.and(page.locator(":focus")).waitFor();
    await device.tap();
    await choose("server");
    await project.tap();
    await choose("Remote");
    await button("Close filters").tap();
    await filters.and(page.locator(":focus")).waitFor();
    await remote.waitFor();
    expect(await local.count()).toBe(0);
    expect(
      await header.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);

    await archive.tap();
    await list.getByText("Past on server").waitFor();
    expect(await archive.getAttribute("aria-pressed")).toBe("true");
    expect(await list.getByText("Past on laptop").count()).toBe(0);
    await archive.tap();
    await button("Remove device filter for server").tap();
    await button("Remove project filter for Remote · server").waitFor();
    expect(await local.count()).toBe(0);
    await filters.press("Enter");
    await device.press("Enter");
    await choose("laptop");
    expect(await project.innerText()).toBe("All projects");
    await project.press("Enter");
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    await project.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Escape");
    await filters.and(page.locator(":focus")).waitFor();
    await local.waitFor();
    expect(await remote.count()).toBe(0);
    await button("Search chats").tap();
    await search.fill("missing");
    await list.getByText("No chats match your search.").waitFor();
    await header.getByRole("button", { name: "Clear filters" }).tap();
    expect(await search.inputValue()).toBe("");
    await local.waitFor();
    await remote.waitFor();
  } finally {
    await browser.close();
  }
}, 18000);

test("settings manage projects on the chosen computer and preserve the draft", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.setDefaultTimeout(4000);
    await fixture(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const textbox = (name: string) => dialog.getByRole("textbox", { name });
    const signal = (event: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
    const focus = (name: string) =>
      page.waitForFunction(
        (label) =>
          (document.activeElement?.getAttribute("aria-label") ??
            document.activeElement?.textContent) === label,
        name,
      );
    const draft = page.locator("[data-chat-composer] textarea");
    await draft.fill("Keep me");
    await button("Настройки").tap();
    await page.getByRole("combobox", { name: "Раздел настроек" }).tap();
    await page.getByRole("option", { name: "Проекты" }).tap();
    await page.getByText("/work/local").waitFor();
    await page.getByRole("combobox", { name: "Компьютер" }).tap();
    await page.getByRole("option", { name: "server" }).tap();
    await button('Переименовать проект "Remote"').waitFor();
    expect(await page.getByText("/work/local").count()).toBe(0);
    expect(
      await page
        .getByRole("main")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBe(0);
    await button("Добавить проект").tap();
    expect(await button("Выбрать папку на компьютере").count()).toBe(0);
    await textbox("Папка проекта").fill("relative");
    await button("Добавить").tap();
    await dialog.getByRole("alert").waitFor();
    expect(
      await textbox("Папка проекта").evaluate(
        (el) => el === document.activeElement,
      ),
    ).toBe(true);
    await textbox("Папка проекта").fill("/work/app");
    await textbox("Название").fill("App");
    await button("Добавить").tap();
    await page.getByText("/work/app").waitFor();
    await button("Добавить проект").tap();
    await textbox("Папка проекта").fill("/work/app");
    await button("Добавить").tap();
    await page
      .getByText('Эта папка уже добавлена как проект "App".')
      .first()
      .waitFor();
    expect(await page.getByText("/work/app").count()).toBe(1);
    await button('Переименовать проект "App"').tap();
    await textbox("Название проекта").fill("invalid/name");
    await textbox("Название проекта").press("Enter");
    await dialog.getByRole("alert").waitFor();
    await textbox("Название проекта").fill(" New app ");
    await textbox("Название проекта").press("Enter");
    await focus('Переименовать проект "New app"');
    await button('Удалить проект "New app"').click();
    await focus("Отмена");
    await page.keyboard.press("Escape");
    await focus('Удалить проект "New app"');
    await button('Удалить проект "New app"').tap();
    await button("Удалить").tap();
    await focus("Добавить проект");
    await page.getByText("/work/app").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1050, height: 720 });
    await button("Проекты").waitFor();
    await button('Удалить проект "Remote"').click();
    await signal("fixture-rename");
    await button("Проверить список").click();
    await button('Удалить проект "Updated"').click();
    await signal("fixture-unknown");
    await button("Удалить").click();
    await button("Проверить список").click();
    await signal("fixture-disconnect");
    await page.getByText("Нет связи с server.").waitFor();
    expect(await button("Добавить проект").isDisabled()).toBe(true);
    await signal("fixture-disconnect");
    await button('Удалить проект "Updated"').waitFor();
    expect(await page.locator("body").getAttribute("data-project-writes")).toBe(
      JSON.stringify([
        "server.create./work/app",
        "server.create./work/app",
        "server.rename.new",
        "server.delete.new",
        "server.delete.p",
      ]),
    );
    await button("Назад").click();
    expect(await draft.inputValue()).toBe("Keep me");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
