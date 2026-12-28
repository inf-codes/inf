import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page) {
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
  await page.addInitScript(() => {
    let revision = 0;
    let enabled = true;
    let online = true;
    let conflict = false;
    const writes: string[] = [];
    const versions: Record<string, Json>[] = [];
    const publish = () => {
      revision++;
      const machine = (id: string) => ({
        online: id === "laptop" || online,
        snapshot: {
          revision,
          plugins: {
            chats: [],
            projects: [{ id: "p", name: id === "laptop" ? "Local" : "Remote" }],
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
  });
  await page.goto(appOrigin);
}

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
