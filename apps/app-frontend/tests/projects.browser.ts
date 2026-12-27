import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function fixture(page: Page) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "projects")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript(() => {
    const folders = {
      laptop: [{ id: "p", name: "Local", path: "/work/local" }],
      server: [{ id: "p", name: "Remote", path: `/work/${"long".repeat(32)}` }],
    };
    let revision = 0;
    let online = true;
    let loseReply = false;
    const publish = () => {
      revision++;
      const machine = (id: keyof typeof folders) => ({
        online: id !== "server" || online,
        snapshot: {
          revision,
          plugins: {
            chats: [],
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
        if (action.action === "list") return reply(rows);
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
  });
  await page.goto(appOrigin);
}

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
