import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

test.each([false, true])(
  "project files and agent skills in the packaged composer (touch %s)",
  async (touch) => {
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "suggestions")
      .replace(localeMarker, "ru");
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: touch
          ? { width: 390, height: 780 }
          : { width: 1180, height: 800 },
        deviceScaleFactor: 2,
        isMobile: touch,
        hasTouch: touch,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) =>
        route.request().url() === appOrigin
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.addInitScript(() => {
        const project = { id: "atlas", name: "Atlas" };
        const agent = {
          id: "codex",
          name: "Codex",
          kind: "codex",
          enabled: true,
          available: true,
          bridge: true,
        };
        const model = {
          id: "test",
          name: "Codex",
          default: true,
          efforts: [],
          serviceTiers: [],
        };
        localStorage.setItem(
          "inf.codes.providers.studio.default",
          JSON.stringify({
            provider: agent.id,
            model: model.id,
            modelName: model.name,
          }),
        );
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") {
              const plugins = {
                chats: [],
                projects: [project],
                providers: { items: [agent], turns: {} },
              };
              window.__infReceive?.({
                type: "view",
                view: {
                  local: null,
                  nodes: {
                    studio: {
                      online: true,
                      snapshot: { revision: 1, plugins },
                    },
                  },
                },
              });
            }
            if (message.type !== "dispatch") return;
            const { id, action, target } = message;
            if (target !== "studio") throw Error("Wrong target");
            const reply = (Ok: Json) =>
              window.__infReceive?.({ type: "response", id, result: { Ok } });
            const payload = action.payload as {
              projectId: string;
              query: string;
              path: string;
              id: string;
              data: string;
              text: string;
              attachments: string[];
            };
            switch (action.action) {
              case "models":
                return reply([model]);
              case "list":
                return reply([{ ...project, path: "/work/atlas" }]);
              case "search":
                if (payload.projectId !== "atlas") throw Error("Wrong project");
                if (payload.query === "slow") {
                  document.body.dataset.slow = "true";
                  window.addEventListener(
                    "release",
                    () => reply({ paths: ["stale.md"] }),
                    { once: true },
                  );
                  return;
                }
                if (payload.query === "long")
                  return reply({
                    paths: [`src/${"long-name-".repeat(20)}.ts`],
                  });
                return reply({
                  paths: [
                    "src/layout/header.tsx",
                    "src/navigation/header.tsx",
                    "tests/header.test.tsx",
                  ],
                  truncated: false,
                });
              case "file":
                if (!payload.path.startsWith("src/")) throw Error("Wrong file");
                document.body.dataset.path = payload.path;
                return reply({
                  size: 4,
                  version: "a".repeat(64),
                  data: btoa("test"),
                });
              case "skills":
                if (payload.id !== agent.id || payload.projectId !== project.id)
                  throw Error("Wrong agent");
                return reply({
                  supported: true,
                  multiple: true,
                  skills: [
                    {
                      name: "review",
                      description: "Review code for errors",
                    },
                    {
                      name: "accessibility",
                      description: "Review interface accessibility",
                    },
                    {
                      name: "design-system",
                      description: "Project components and styles",
                    },
                  ],
                });
              case "create":
                return reply({ id: "created" });
              case "upload":
                document.body.dataset.upload = payload.data;
                return reply({ offset: 4 });
              case "send":
                document.body.dataset.sent = JSON.stringify(payload);
                return reply({
                  id: 1,
                  text: payload.text,
                  attachments: [
                    {
                      id: payload.attachments[0],
                      name: "header.tsx",
                      size: 4,
                      mimeType: "text/plain",
                    },
                  ],
                });
              default:
                return reply(null);
            }
          },
        };
      });
      await page.goto(appOrigin);
      const composer = page.locator("[data-chat-composer]");
      const input = composer.locator("textarea");
      const option = (name: string) =>
        composer.getByRole("option", { name, exact: false });
      await input.waitFor();
      const height = () => input.evaluate((field) => field.clientHeight);
      const single = await height();
      await input.fill("First\nSecond\n");
      const multiline = await height();
      expect(multiline).toBeGreaterThan(single * 2);
      await page.evaluate(() => {
        window.addEventListener("error", (event) => {
          if (event.message.includes("ResizeObserver loop"))
            document.body.dataset.loop = event.message;
        });
        location.hash = "/settings";
      });
      await input.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await input.waitFor();
      expect(await input.inputValue()).toBe("First\nSecond\n");
      expect(await height()).toBe(multiline);
      await input.fill("Long line ".repeat(120));
      expect(
        await input.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(true);
      await input.fill("");
      expect(await height()).toBe(single);
      expect(await page.locator("body").getAttribute("data-loop")).toBeNull();
      await composer.getByRole("button", { name: /Выбрать проект/ }).click();
      await page.getByRole("menuitemradio", { name: /Atlas/ }).click();
      await page
        .getByRole("menuitemradio", { name: /Atlas/ })
        .waitFor({ state: "hidden" });
      await composer
        .getByRole("button", { name: /Выбрать проект.*Atlas/ })
        .waitFor();
      await input.click();
      await input.fill("hi@example.test $5");
      expect(await composer.getByRole("listbox").count()).toBe(0);
      await input.dispatchEvent("compositionstart");
      await input.fill("@head");
      await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      expect(await composer.getByRole("listbox").count()).toBe(0);
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      await input.dispatchEvent("compositionend");
      await input.fill("@slow");
      await page.locator("body[data-slow]").waitFor({ state: "attached" });
      await input.press("Enter");
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      await input.press("Escape");
      await composer.getByRole("listbox").waitFor({ state: "hidden" });
      await input.fill("Проверь @head");
      await option("src/navigation").waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("release")));
      expect(await option("stale.md").count()).toBe(0);
      await input.press("ArrowDown");
      if (touch) await option("src/navigation").tap();
      else await input.press("Tab");
      const rich = composer.locator(".ProseMirror");
      await rich.waitFor();
      expect(await page.locator("body").getAttribute("data-path")).toBe(
        "src/navigation/header.tsx",
      );
      await page.keyboard.insertText(" с помощью $");
      await option("$review").waitFor();
      if (touch) await option("$review").tap();
      else await page.keyboard.press("Enter");
      await composer.getByRole("listbox").waitFor({ state: "hidden" });
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      const tokens = rich.locator("[data-prompt-token]");
      expect(await tokens.allTextContents()).toEqual(["#1 header.tsx"]);
      await page.keyboard.insertText("@head");
      await option("src/layout").click();
      await composer
        .getByRole("button", { name: "Убрать src/layout/header.tsx" })
        .waitFor();
      expect(await tokens.allTextContents()).toEqual([
        "#1 src/navigation/header.tsx",
        "#2 src/layout/header.tsx",
      ]);
      await page.keyboard.insertText("@long");
      await option("long-name").click();
      const long = composer.getByRole("button", {
        name: /Убрать src\/long-name/,
      });
      await long.waitFor();
      expect(
        await rich.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await long.click();
      await composer
        .getByRole("button", { name: "Убрать src/layout/header.tsx" })
        .click();
      expect(await tokens.allTextContents()).toEqual(["#1 header.tsx"]);
      await composer.locator('button[type="submit"]').click();
      await page.locator("body[data-sent]").waitFor({ state: "attached" });
      const sent = JSON.parse(
        (await page.locator("body").getAttribute("data-sent")) ?? "{}",
      );
      expect(sent.text).toBe("Проверь [File #1] с помощью $review ");
      expect(sent.skills).toEqual([
        { name: "review", start: sent.text.indexOf("$") },
      ]);
      expect(await page.locator("body").getAttribute("data-upload")).toBe(
        btoa("test"),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);
