import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page, count = 0) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "memory")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript((count) => {
    let revision = 0;
    let enabled = true;
    let online = true;
    let conflict = false;
    let group = "a";
    const writes: string[] = [];
    const versions: Record<string, Json>[] = [];
    const publish = () => {
      revision++;
      const machine = (id: string) => ({
        online: id === "laptop" || online,
        snapshot: {
          revision,
          plugins: {
            settings: { scope: group.repeat(64), themes: {} },
            chats: [],
            projects: [
              { id: "p", name: id === "laptop" ? "Local" : "Remote" },
              ...Array.from({ length: count }, (_, i) => ({
                id: String(i + 1).padStart(32, "0"),
                name: `${id} service ${i + 1}`,
              })),
            ],
            memory: revision,
            plugins: {
              memory: {
                manifest: {
                  id: "memory",
                  api: 1,
                  title: "Memory",
                  version: "1.0.0",
                  slot: null,
                  methods: ["list"],
                  calls: [],
                },
                required: false,
                digest: null,
                writer: "server",
                revision,
                status: enabled ? "enabled" : "disabled",
              },
            },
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
    window.addEventListener("fixture-network", () => {
      online = !online;
      publish();
    });
    window.addEventListener("fixture-conflict", () => {
      conflict = true;
    });
    window.addEventListener("fixture-group", () => {
      group = group === "a" ? "b" : "a";
      publish();
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        const reply = (Ok: Json) =>
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        const payload = action.payload as Record<string, Json>;
        if (action.plugin === "plugins" && payload.id === "memory") {
          enabled = action.action === "enable";
          publish();
          return reply(null);
        }
        if (action.plugin !== "memory") return reply(null);
        if (!enabled) throw Error("Unexpected request after disabling memory");
        const row = versions.at(-1);
        if (action.action === "list") {
          if (group === "b")
            document.body.dataset.nextGroupFilter = JSON.stringify(payload);
          if (count)
            document.body.dataset.memoryFilter = JSON.stringify([
              target,
              payload,
            ]);
          const match =
            row &&
            target === "server" &&
            (!payload.query || payload.query === "тест") &&
            payload.scope !== "global";
          return reply({ memories: match ? [row] : [], total: match ? 1 : 0 });
        }
        if (target !== "server" || payload.projectId !== "p")
          throw Error("Wrong project or computer");
        if (action.action === "get") return reply(row ?? null);
        if (action.action === "history")
          return reply({
            history: versions.map((memory) => ({ memory })),
            total: versions.length,
          });
        writes.push(
          [action.action, payload.expectedVersion ?? payload.scope].join("."),
        );
        document.body.dataset.memoryWrites = JSON.stringify(writes);
        if (conflict) {
          conflict = false;
          window.__infReceive?.({
            type: "response",
            id,
            result: { Err: "busy" },
          });
          return;
        }
        if (action.action === "forget") {
          const version = versions.length + 1;
          versions.length = 0;
          reply({ id: "mem_id", version });
        } else {
          const record = {
            ...row,
            ...payload,
            id: "mem_id",
            writeReason: payload.reason,
            createdAt: 1,
            updatedAt: 2,
            version: versions.length + 1,
            sourceChatId: null,
          };
          versions.push(record);
          reply(record);
        }
        publish();
      },
    };
  }, count);
  await page.goto(appOrigin);
}

test("the memory filter and editor reach distant scopes without losing input", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    await open(page, 1200);
    const combo = (name: string) => page.getByRole("combobox", { name });
    const option = (name: string) =>
      page.getByRole("option", { name, exact: true });
    await page.getByRole("button", { name: "Настройки" }).tap();
    await combo("Раздел настроек").tap();
    await option("Память").tap();
    const search = page.getByRole("searchbox");
    await search.fill("планы");
    const scope = combo("Область действия");
    await scope.tap();
    const list = page.getByRole("listbox");
    await list.locator('[role="option"]:focus').waitFor();
    expect(await list.getByRole("option").count()).toBeLessThan(80);
    await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await option("laptop service 1200").tap();
    await page.waitForFunction(() =>
      document.body.dataset.memoryFilter?.includes("1200"),
    );
    expect(await search.inputValue()).toBe("планы");
    await page.getByRole("button", { name: "Добавить запись" }).tap();
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Имя записи" });
    await name.fill("sample");
    const field = dialog.getByRole("combobox", { name: "Область действия" });
    expect(await field.innerText()).toContain("laptop service 1200");
    await field.press("Enter");
    await option("laptop service 1200").and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    expect(await field.innerText()).toContain("Общие для всех чатов");
    expect(await name.inputValue()).toBe("sample");
    await page.keyboard.press("Escape");
    await combo("Компьютер").tap();
    await option("server").tap();
    expect(await scope.innerText()).toBe("Все записи");
    await scope.tap();
    await option("Remote").tap();
    await search.fill("private search");
    await page.getByRole("button", { name: "Добавить запись" }).tap();
    await name.fill("private-note");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-network")),
    );
    expect(await name.inputValue()).toBe("private-note");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-network")),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-group")));
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.body.dataset.nextGroupFilter);
    expect(await search.inputValue()).toBe("");
    expect(await scope.innerText()).toBe("Все записи");
    expect(await combo("Компьютер").innerText()).toContain("laptop");
    expect(
      await page.evaluate(() =>
        JSON.parse(document.body.dataset.nextGroupFilter ?? "null"),
      ),
    ).toEqual({ limit: 20, offset: 0 });
    expect(
      await page.evaluate(() => document.body.dataset.memoryWrites),
    ).toBeUndefined();
    await combo("Компьютер").tap();
    await option("server").tap();
    await scope.tap();
    await option("Remote").tap();
    await page.getByRole("button", { name: "Добавить запись" }).tap();
    await name.fill("fresh-note");
    await dialog
      .getByRole("textbox", { name: "Кратко для агента" })
      .fill("Check");
    await dialog
      .getByRole("textbox", { name: "Подробности" })
      .fill("Run tests");
    await dialog.getByRole("button", { name: "Сохранить" }).tap();
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.body.dataset.memoryWrites)).toBe(
      JSON.stringify(["add.project"]),
    );
  } finally {
    await browser.close();
  }
}, 18000);

test("memory settings keep node and project, guard stale writes, and follow the catalog switch", async () => {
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
    await open(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const signal = (name: string) =>
      page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
    const select = async (label: string, value: string) => {
      await page.getByRole("combobox", { name: label }).tap();
      await page.getByRole("option", { name: value, exact: true }).tap();
    };
    const dialog = page.getByRole("dialog");
    const text = (name: string) => dialog.getByRole("textbox", { name });
    const draft = page.locator("[data-chat-composer] textarea");
    const entry = button('Открыть запись "project-checks"');
    const fits = (el: Element) => el.scrollWidth <= el.clientWidth;
    await draft.fill("Keep me");
    await button("Настройки").tap();
    await select("Раздел настроек", "Память");
    await select("Компьютер", "server");
    await select("Область действия", "Remote");
    await button("Добавить запись").tap();
    await text("Имя записи").fill("project-checks");
    await text("Кратко для агента").fill("Запусти тест");
    await text("Подробности").fill("bun test");
    await text("Теги через запятую").fill("bun, test");
    await dialog.getByRole("switch").tap();
    expect(await dialog.evaluate(fits)).toBe(true);
    await button("Сохранить").tap();
    await entry.waitFor();
    expect(await page.getByRole("main").evaluate(fits)).toBe(true);
    expect(await entry.innerText()).toContain("#bun");
    const search = page.getByRole("searchbox");
    await search.fill("нет");
    await page.getByText("Записей по этому запросу нет.").waitFor();
    await search.fill("тест");
    await entry.tap();
    await text("Подробности").waitFor();
    expect(await text("Подробности").inputValue()).toBe("bun test");
    expect(await dialog.getByRole("switch").getAttribute("aria-checked")).toBe(
      "true",
    );
    await text("Кратко для агента").fill("Обновлённый тест");
    await button("Сохранить").tap();
    await page.getByText("Обновлённый тест").waitFor();
    await page.setViewportSize({ width: 1050, height: 720 });
    await entry.click();
    await button("История изменений").click();
    await dialog.locator("summary").first().click();
    await dialog.getByText("Запусти тест").waitFor();
    await signal("fixture-conflict");
    await button("Сохранить").click();
    await button("Проверить список").click();
    await entry.click();
    await button("Удалить").click();
    expect(await text("Подробности").count()).toBe(0);
    await button("Отмена").click();
    expect(await text("Подробности").inputValue()).toBe("bun test");
    await button("Удалить").click();
    await button("Удалить").click();
    await entry.waitFor({ state: "detached" });
    expect(await page.locator("body").getAttribute("data-memory-writes")).toBe(
      JSON.stringify(["add.project", "update.1", "update.2", "forget.2"]),
    );
    await signal("fixture-network");
    await page.getByText("Нет связи с server.").waitFor();
    expect(await button("Добавить запись").isDisabled()).toBe(true);
    await signal("fixture-network");
    await button("Назад").click();
    await button("Плагины").click();
    // The catalog preview only shows the first six tools.
    await search.fill("memory");
    const toggle = page.getByRole("switch", { name: "Память", exact: true });
    expect(await toggle.getAttribute("aria-checked")).toBe("true");
    await toggle.click();
    await page
      .getByRole("switch", { name: "Память", checked: false })
      .waitFor();
    await button("Назад").click();
    await button("Настройки").click();
    await button("Проекты").waitFor();
    expect(await button("Память").count()).toBe(0);
    await button("Назад").click();
    expect(await draft.inputValue()).toBe("Keep me");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
