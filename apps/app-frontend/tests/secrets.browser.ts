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
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "secrets")
    .replace(localeMarker, "ru");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  await page.addInitScript(() => {
    let revision = 0;
    let enabled = true;
    let online = true;
    let uncertain = false;
    const pending = new Set(["laptop", "server"]);
    const mutations: string[] = [];
    function publish() {
      revision++;
      function machine(node: string) {
        const secrets: Record<string, string> = pending.has(node)
          ? { "1": "ticket" }
          : {};
        return {
          online: node === "laptop" || online,
          snapshot: {
            revision,
            plugins: {
              chats: [
                {
                  id: "1",
                  title: node === "server" ? "Сервис" : "Проект",
                  updatedAt: 1,
                  messageCount: 0,
                },
              ],
              secrets,
              plugins: {
                secrets: {
                  manifest: {
                    id: "secrets",
                    api: 1,
                    title: "Секреты",
                    version: "1.0.0",
                    slot: "chats.widgets",
                    methods: [
                      "request",
                      "details",
                      "submit",
                      "cancel",
                      "status",
                    ],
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
        };
      }
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: { laptop: machine("laptop"), server: machine("server") },
        },
      });
    }
    window.addEventListener("network", () => {
      online = !online;
      publish();
    });
    window.addEventListener("refresh", publish);
    window.addEventListener("uncertain", () => {
      uncertain = true;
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
        if (action.plugin === "plugins" && payload.id === "secrets") {
          enabled = action.action === "enable";
          publish();
          return reply(null);
        }
        if (action.plugin !== "secrets") {
          if (raw.includes("fixture-entry"))
            throw Error("Input leaked to another plugin");
          return reply(
            action.action === "messages"
              ? { messages: [], hasMore: false }
              : null,
          );
        }
        if (
          !enabled ||
          !pending.has(target) ||
          payload.chatId !== "1" ||
          payload.requestId !== "ticket"
        )
          throw Error("Unexpected secret request");
        if (action.action === "status") {
          document.body.dataset.checked = target;
          return reply({ status: "pending" });
        }
        if (action.action === "details") {
          return reply({
            chatId: "1",
            requestId: "ticket",
            path: `/workspace/${target}/.env.local`,
            purpose: "Подключение к сервису",
            fields: [
              { name: "API_KEY", description: "Ключ API" },
              { name: "API_SECRET", description: null },
            ],
          });
        }
        mutations.push(`${target}.${action.action}`);
        document.body.dataset.mutations = mutations.join(",");
        if (action.action === "submit") {
          const values = payload.values as Record<string, Json>;
          if (
            values.API_KEY !== "fixture-entry-one" ||
            values.API_SECRET !== "fixture-entry-two"
          )
            throw Error("Unexpected secret fields");
          if (uncertain) {
            uncertain = false;
            return window.__infReceive?.({
              type: "response",
              id,
              result: { Err: "outcome_unknown" },
            });
          }
          reply({ status: "written" });
        } else if (action.action === "cancel" && !("values" in payload)) {
          reply(true);
        } else throw Error("Unexpected mutation");
        pending.delete(target);
        publish();
      },
    };
  });
  await page.goto(appOrigin);
}

test("secret fields stay with one node and request, redact by default and clear on navigation", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 800 },
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.text().includes("fixture-entry"))
        errors.push("console error or leaked value");
    });
    await open(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const signal = (name: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
    const chat = (name: string) =>
      page
        .locator(".workspace-sidebar")
        .getByText(name, { exact: true })
        .click();
    const form = page.getByRole("form", { name: "Запрос секретов" });
    const key = form.getByLabel("API_KEY", { exact: true });
    const secret = form.getByLabel("API_SECRET", { exact: true });
    const path = (node: string) =>
      form.getByText(`/workspace/${node}/.env.local`);
    const mutations = () => page.locator("body").getAttribute("data-mutations");
    await chat("Сервис");
    await path("server").waitFor();
    await form.getByText("Ключ API").waitFor();
    expect(await key.getAttribute("type")).toBe("password");
    await key.fill("fixture-entry-private");
    await button("Показать API_KEY").click();
    expect(await key.getAttribute("type")).toBe("text");
    expect(await secret.getAttribute("type")).toBe("password");
    await button("Скрыть API_KEY").click();
    await signal("refresh");
    expect(await key.inputValue()).toBe("fixture-entry-private");
    await chat("Проект");
    await path("laptop").waitFor();
    expect(await key.inputValue()).toBe("");
    await chat("Сервис");
    await path("server").waitFor();
    expect(await key.inputValue()).toBe("");
    await key.fill("fixture-entry-private");
    await signal("network");
    await form.waitFor({ state: "detached" });
    await signal("network");
    expect(await key.inputValue()).toBe("");
    await key.evaluate((input) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "first\nsecond");
      input.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    });
    await form.getByRole("alert").waitFor();
    expect(await mutations()).toBeNull();
    await key.fill("fixture-entry-one");
    await secret.fill("fixture-entry-two");
    await signal("uncertain");
    await button("Записать в файл").click();
    await button("Обновить запрос").click();
    expect(await key.inputValue()).toBe("");
    expect(await page.locator("body").getAttribute("data-checked")).toBe(
      "server",
    );
    expect(await mutations()).toBe("server.submit");
    await page.setViewportSize({ width: 320, height: 568 });
    expect(
      await form.evaluate((el) => {
        const panel = el.parentElement;
        return (
          panel &&
          panel.scrollWidth <= panel.clientWidth &&
          panel.scrollHeight <= panel.clientHeight
        );
      }),
    ).toBe(true);
    await key.fill("fixture-entry-one");
    await secret.fill("fixture-entry-two");
    await button("Записать в файл").click();
    await form.waitFor({ state: "detached" });
    await page.getByText("Секреты записаны в файл").waitFor();
    await page.setViewportSize({ width: 1100, height: 800 });
    await chat("Проект");
    await key.fill("fixture-entry-private");
    await button("Плагины").click();
    await page.getByRole("searchbox").fill("secrets");
    const toggle = page.getByRole("switch", { name: "Секреты", exact: true });
    await toggle.waitFor();
    expect(await toggle.getAttribute("aria-checked")).toBe("true");
    await toggle.click();
    await page
      .getByRole("switch", { name: "Секреты", checked: false })
      .waitFor();
    await button("Назад").click();
    expect(await form.count()).toBe(0);
    await button("Плагины").click();
    await page.getByRole("searchbox").fill("secrets");
    await toggle.click();
    await page
      .getByRole("switch", { name: "Секреты", checked: true })
      .waitFor();
    await button("Назад").click();
    expect(await key.inputValue()).toBe("");
    await button("Отмена").click();
    await form.waitFor({ state: "detached" });
    expect(await mutations()).toBe("server.submit,server.submit,laptop.cancel");
    expect(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ).not.toContain("fixture-entry");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
