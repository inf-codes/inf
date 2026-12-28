import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium, type Locator } from "playwright-core";
import { contrast, presets } from "../../../plugins/settings/palette";

test("the packaged WebView recolors mounted and streamed code independently of the app", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "syntax")
      .replace(localeMarker, "ru");
    await page.route("**/*", (route) => {
      if (route.request().url() === appOrigin)
        return route.fulfill({ contentType: "text/html", body: html });
      errors.push("Unexpected resource request");
      return route.abort();
    });

    const source = 'const tag = "<img src=x>";  \n\n\tconsole.log(tag);\n';
    const patch = "@@ -1 +1 @@\n-const n = 1;\n+const n = 2;\n";
    const themes = {
      ["1".repeat(32)]: {
        revision: 1,
        writer: "mac",
        theme: { name: "Слива", colors: presets.purple },
      },
      ["2".repeat(32)]: {
        revision: 1,
        writer: "mac",
        theme: { name: "Коралл", colors: presets.red },
      },
    };
    await page.addInitScript(
      ({ source, patch, themes }) => {
        if (!localStorage.getItem("inf.codes.codeScheme"))
          localStorage.setItem("inf.codes.codeScheme", "../unknown");
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              document.body.dataset.clip = text;
            },
          },
        });
        const now = Date.now();
        const start = "Use `tag`.\n\n```ts\n";
        const text = [
          start,
          source,
          "\n```\n\n```unknown\n<img src=x>\n```",
        ].join("");
        let revision = 0;
        function publish() {
          const turn = {
            id: "turn",
            status: "running",
            provider: "demo",
            text: revision ? text : `${start}const tag =`,
            activities: [{ kind: "diff", path: "test.ts", text: patch }],
          };
          const plugins = {
            settings: { scope: "a".repeat(64), themes },
            chats: [
              { id: "chat", title: "Цвета", updatedAt: now, messageCount: 1 },
            ],
            providers: { items: [], turns: { chat: turn } },
          };
          window.__infReceive?.({
            type: "view",
            view: {
              local: null,
              nodes: {
                mac: {
                  online: true,
                  snapshot: { revision: ++revision, plugins },
                },
              },
            },
          });
        }
        window.addEventListener("advance", publish);
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") return publish();
            if (message.type !== "dispatch") return;
            const { id, action } = message;
            const Ok =
              action.action === "messages"
                ? {
                    hasMore: false,
                    messages: [
                      {
                        id: 1,
                        role: "user",
                        text: "Пример",
                        createdAt: now,
                        turnId: "turn",
                      },
                    ],
                  }
                : null;
            window.__infReceive?.({ type: "response", id, result: { Ok } });
          },
        };
      },
      { source, patch, themes },
    );

    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const editor = page.locator(".workspace-editor");
    const block = editor.locator('[data-state="streaming"] pre code').first();
    const diff = editor.locator('[data-slot="file-diff-viewport"]');
    const picker = page.getByRole("combobox", { name: "Подсветка кода" });
    const preview = page
      .getByRole("region", { name: "Подсветка кода" })
      .locator("pre");
    // Check the actual color and catch ancestor filters that desaturate it.
    const check = async (container: Locator, word: string, rgb: string) => {
      await page.waitForFunction(
        ([el, word, color]) =>
          [...el.querySelectorAll("span")].some(
            (token) =>
              token.textContent === word &&
              getComputedStyle(token).color === color,
          ),
        [await container.elementHandle(), word, rgb] as const,
      );
      const token = container.getByText(word, { exact: true }).first();
      expect(
        await token.evaluate((el) => {
          for (let node: Element | null = el; node; node = node.parentElement)
            if (getComputedStyle(node).filter !== "none") return false;
          return true;
        }),
      ).toBe(true);
    };
    const dark = "rgb(255, 148, 146)";
    const light = "rgb(160, 17, 31)";
    const pink = "rgb(255, 121, 198)";

    await page.goto(appOrigin);
    await button("Показать боковую панель").tap();
    await page.getByText("Цвета", { exact: true }).tap();
    await check(block, "const", dark);
    const language = editor.getByText("typescript", { exact: true });
    expect(await language.evaluate((el) => getComputedStyle(el).color)).toBe(
      "rgb(173, 173, 173)",
    );
    await page.evaluate(() => window.dispatchEvent(new Event("advance")));
    await block.getByText("log", { exact: true }).waitFor();
    await button("Скопировать код").first().tap();
    expect(await page.locator("body").getAttribute("data-clip")).toBe(source);
    expect(await editor.locator("p code").innerHTML()).toBe("tag");
    const unknown = editor.locator("pre code").last();
    expect(await unknown.textContent()).toContain("<img src=x>");
    expect(await unknown.locator("[style], img").count()).toBe(0);
    expect(await editor.locator("pre img").count()).toBe(0);
    await check(diff, "const", dark);
    for (const marker of ["+", "−"])
      await diff
        .getByText(marker, { exact: true })
        .and(diff.locator(".select-none"))
        .waitFor();
    await button("Скопировать изменения").tap();
    expect(await page.locator("body").getAttribute("data-clip")).toBe(patch);

    const mounted = await block.elementHandle();
    await page.goto(`${appOrigin}#/settings/settings/appearance`);
    await picker.getByText("Как в приложении").waitFor();
    for (const [label, expected] of [
      ["Коралл", light],
      ["OLED", dark],
      ["Светлая", light],
      ["Слива", dark],
    ]) {
      await button(label).tap();
      await check(preview, "function", expected);
      await check(block, "const", expected);
    }
    await picker.press("Enter");
    await page
      .getByRole("option", { name: "Как в приложении", selected: true })
      .waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await picker.and(page.locator(":focus")).waitFor();
    await picker.getByText("Dracula").waitFor();
    await check(preview, "function", pink);
    await check(block, "const", pink);
    await check(diff, "const", pink);
    expect(await mounted.evaluate((el) => el.isConnected)).toBe(true);
    expect(await button("Слива").getAttribute("aria-pressed")).toBe("true");
    await button("Коралл").tap();
    await check(preview, "function", pink);
    await page.reload();
    await picker.getByText("Dracula").waitFor();
    await check(preview, "function", pink);
    expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
    await page.setViewportSize({ width: 320, height: 568 });
    expect(
      await preview.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    // The preview uses the same foreground and paper as the chat, even for
    // explicit dark schemes against a light application background.
    for (const [name, keyword] of [
      ["GitHub Dark HC", dark],
      ["Dark+", "rgb(86, 156, 214)"],
      ["Dracula", pink],
      ["Gruvbox Light", "rgb(175, 58, 3)"],
      ["Light+", "rgb(0, 0, 255)"],
      ["GitHub Light HC", light],
    ]) {
      await picker.tap();
      await page.getByRole("option", { name, exact: true }).tap();
      await check(preview, "function", keyword);
      const { bg, colors } = await preview.evaluate((el) => {
        const hex = (rgb: string) =>
          `#${rgb
            .match(/\d+/g)
            ?.map((v) => Number(v).toString(16).padStart(2, "0"))
            .join("")}`;
        return {
          bg: hex(getComputedStyle(el).backgroundColor),
          colors: [
            ...new Set(
              [...el.querySelectorAll("span")].map((span) =>
                hex(getComputedStyle(span).color),
              ),
            ),
          ],
        };
      });
      expect(colors.length).toBeGreaterThan(2);
      for (const color of colors)
        expect(contrast(bg, color)).toBeGreaterThanOrEqual(4.5);
    }
    await picker.tap();
    await page.getByRole("option", { name: "Как в приложении" }).tap();
    await check(preview, "function", light);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
