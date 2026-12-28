import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import { chromium, type Locator, type Page } from "playwright-core";
import { contrast, presets } from "../../../plugins/settings/palette";

// Check the actual color and catch ancestor filters that desaturate it.
const check = async (container: Locator, word: string, rgb: string) => {
  await container
    .page()
    .waitForFunction(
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

const schemes = [
  ["GitHub Dark HC", dark],
  ["Dark+", "rgb(86, 156, 214)"],
  ["Gruvbox Light", "rgb(175, 58, 3)"],
  ["Light+", "rgb(0, 0, 255)"],
  ["GitHub Light HC", light],
  ["Dracula", pink],
] as const;

function palette(el: Element) {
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
}

async function routeBuild(page: Page, phone: boolean, errors: string[]) {
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = phone ? appOrigin : "https://tauri.localhost/";
  const html = phone
    ? (require("../dist-mobile/page.js") as string)
        .replace(channelMarker, "syntax")
        .replace(localeMarker, "ru")
    : "";
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (phone && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (
      !phone &&
      url.origin === new URL(origin).origin &&
      (url.pathname === "/" ||
        url.pathname === "/favicon.svg" ||
        url.pathname.startsWith("/assets/"))
    )
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
      });
    errors.push("Unexpected resource request");
    return route.abort();
  });
  return origin;
}

test("the packaged WebView recolors mounted and streamed code independently of the app", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    await routeBuild(page, true, errors);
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
    await page.goto(appOrigin);
    await button("Показать боковую панель").tap();
    await page.getByText("Цвета", { exact: true }).tap();
    await check(block, "const", dark);
    const language = editor.getByText("typescript", { exact: true });
    expect(await language.evaluate((el) => getComputedStyle(el).color)).toBe(
      "rgb(183, 182, 189)",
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
    const changes = editor.getByRole("button", { name: /test\.ts/ });
    expect(await changes.getAttribute("aria-expanded")).toBe("false");
    expect(await diff.count()).toBe(0);
    await changes.tap();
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
      await check(diff, "const", expected);
    }
    await picker.press("Enter");
    await page
      .getByRole("option", { name: "Как в приложении", selected: true })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("End");
    await page
      .getByRole("option", { name: "Dracula", exact: true })
      .and(page.locator(":focus"))
      .waitFor();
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
    for (const [name, keyword] of schemes) {
      await picker.tap();
      await page.getByRole("option", { name, exact: true }).tap();
      await check(preview, "function", keyword);
      const { bg, colors } = await preview.evaluate(palette);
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

const maze = [
  "diff --git a/maze.ts b/maze.ts",
  "--- a/maze.ts",
  "+++ b/maze.ts",
  "@@ -1 +1,2 @@",
  "-/* previous implementation",
  "+const width: number = 24;",
  "+  const tag = '<img src=x>';  ",
  "",
].join("\n");
const group = [
  "--- /dev/null",
  "+++ b/maze test.ts\t2026-01-01",
  "@@ -0,0 +1 @@",
  "+const height = 8;",
  "--- a/old file.py",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-def solve():",
  "-    return 2",
].join("\n");

async function journal(page: Page, phone: boolean) {
  await page.addInitScript(
    ({ phone, maze, group }) => {
      localStorage.setItem("inf.codes.theme", "oled");
      localStorage.setItem("inf.codes.language", "ru");
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.clip = text;
          },
        },
      });
      const now = Date.now();
      let revision = 1;
      const child = {
        id: "agent-1",
        name: "check_maze",
        status: "running",
        position: { order: 1, offset: 0 },
      };
      const step = () => ({
        id: 2,
        kind: "edit",
        status: revision > 3 ? "completed" : "running",
      });
      const turn = (): Record<string, Json> => ({
        id: "turn",
        status: "running",
        provider: "demo",
        subagents: [
          { ...child, step: step() },
          ...(revision > 6
            ? [{ ...child, id: "agent-2", name: "check_other", step: step() }]
            : []),
        ],
        activityRevision: revision,
        text:
          "~~~diff\n+++ b/example.ts\n+const answer = 42;\n~~~\n\n~~~ts\nconst visible = 1;\n~~~" +
          (revision > 6
            ? "\n\n~~~patch\n+++ b/example.ts\n+const answer = 42;\n~~~"
            : ""),
        activities: [
          ...(revision > 1
            ? [
                {
                  kind: "diff",
                  id: "edit",
                  path: "other.py",
                  text: "+def test():",
                },
              ]
            : []),
          {
            kind: "diff",
            id: "edit",
            text: maze,
            ...(revision > 1 ? { path: "maze.ts" } : {}),
            status: revision > 1 ? "completed" : "running",
          },
          { kind: "diff", id: "group", text: group },
        ],
      });
      const view = (): NetworkView => ({
        local: phone ? null : "mac",
        nodes: {
          mac: {
            online: true,
            snapshot: {
              revision,
              plugins: {
                chats: [
                  {
                    id: "chat",
                    title: "Maze",
                    messageCount: 1,
                    updatedAt: now,
                  },
                ],
                providers: { items: [], turns: { chat: turn() } },
              },
            },
          },
        },
      });
      const dispatch = ({ action }: Action): Json => {
        if (action === "messages")
          return {
            hasMore: false,
            messages: [
              {
                id: 1,
                createdAt: now,
                turnId: "turn",
                role: "user",
                text: "Check the maze",
              },
            ],
          };
        if (action !== "details") return null;
        const row = { kind: "subagent", id: child.id, status: "running" };
        const edit = { ...row, step: step() };
        const changes = [
          maze,
          "+const active = true;\n",
          "+const exit = 3;\n",
          "+const solved = true;\n",
        ]
          .slice(0, revision - 1)
          .join("");
        return {
          ...turn(),
          activities: [
            ...(revision > 5
              ? [
                  {
                    ...row,
                    step: { ...step(), id: 1 },
                    blocks: [
                      { kind: "diff", text: maze },
                      { kind: "diff", text: maze },
                    ],
                  },
                  // A repeated event for the same invocation updates its row.
                  { ...edit, blocks: [{ kind: "diff", text: maze }] },
                ]
              : []),
            {
              ...edit,
              id: "agent-2",
              blocks: [
                { kind: "diff", text: revision > 6 ? maze : "+private" },
              ],
            },
            {
              ...edit,
              blocks: [{ kind: "diff", text: changes }],
            },
            {
              ...row,
              step: { id: 3, kind: "tool", status: "completed" },
              blocks: [
                { kind: "code", language: "ts", text: "const check = true;" },
              ],
            },
          ],
        };
      };
      let publish: () => void;
      window.addEventListener("advance", () => {
        revision++;
        publish();
      });
      if (phone) {
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") {
              publish = () =>
                window.__infReceive?.({ type: "view", view: view() });
              publish();
            } else if (message.type === "dispatch") {
              window.__infReceive?.({
                type: "response",
                id: message.id,
                result: { Ok: dispatch(message.action) },
              });
            }
          },
        };
      } else {
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            async invoke(
              command: string,
              args: {
                onUpdate: { onmessage(view: NetworkView): void };
                action: Action;
              },
            ) {
              if (command === "subscribe") {
                publish = () => args.onUpdate.onmessage(view());
                publish();
              }
              return command === "dispatch" ? dispatch(args.action) : null;
            },
          },
        });
      }
    },
    { phone, maze, group },
  );
}

for (const phone of [false, true]) {
  const platform = phone ? "mobile" : "desktop";
  test(`chat and child patches on ${platform} keep their source while streaming and switching schemes`, async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: phone
          ? { width: 320, height: 640 }
          : { width: 1240, height: 910 },
        isMobile: phone,
        hasTouch: phone,
        locale: "ru",
        reducedMotion: "reduce",
      });
      const errors: string[] = [];
      const origin = await routeBuild(page, phone, errors);
      await journal(page, phone);
      const click = (target: Locator) =>
        phone ? target.tap() : target.click();
      const toggle = (target: Locator) =>
        phone ? target.tap() : target.press("Enter");
      const editor = page.locator(".workspace-editor");
      const cards = editor.locator('[data-slot="file-diff"]');
      const headers = cards.locator("button[aria-expanded]");
      const expanded = () =>
        headers.evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("aria-expanded") === "true"),
        );
      const openChild = async () => {
        await click(
          editor.getByRole("button", { name: /Запущен подагент/ }).first(),
        );
        await editor.getByRole("heading", { name: "check_maze" }).waitFor();
      };
      const back = async () => {
        await click(page.getByRole("button", { name: /Вернуться в чат/ }));
        await headers.nth(3).waitFor();
      };
      // Settings makes the workspace inert while its mounted code recolors.
      const mazeCard = cards.filter({ hasText: "maze.ts" });
      const header = mazeCard.locator("button[aria-expanded]");
      const viewport = '[data-slot="file-diff-viewport"]';
      const source = mazeCard.locator(viewport);
      const advance = () =>
        page.evaluate(() => window.dispatchEvent(new Event("advance")));
      await page.goto(origin);
      if (phone)
        await click(
          page.getByRole("button", { name: "Показать боковую панель" }),
        );
      await click(page.getByText("Maze", { exact: true }).first());
      await headers.nth(2).waitFor();
      expect(await expanded()).toEqual([false, false, false]);
      expect(await cards.locator(viewport).count()).toBe(0);
      await check(editor.locator("pre code"), "const", dark);
      await editor
        .getByRole("button", {
          name: /maze\.ts.*Добавлено строк 2.*Удалено строк 1/,
        })
        .waitFor();
      const summary = await header.evaluate((el) => ({
        fits:
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().right <= innerWidth,
        counts: [...el.querySelectorAll(".tabular-nums")].map(
          (s) => getComputedStyle(s).color,
        ),
        bars: [...el.querySelectorAll(".size-1\\.5")].map(
          (s) => getComputedStyle(s).backgroundColor,
        ),
        hidden: document.getElementById(el.getAttribute("aria-controls") || "")
          ?.inert,
      }));
      expect(summary.fits).toBe(true);
      expect(summary.hidden).toBe(true);
      const [green, red] = summary.counts;
      expect([green, red]).toEqual([
        "rgb(102, 232, 164)",
        "rgb(255, 150, 161)",
      ]);
      expect(summary.bars).toEqual([green, green, green, red, red]);
      await toggle(header);
      await check(source, "const", dark);
      const opened = await source.elementHandle();
      expect(await source.locator("img").count()).toBe(0);
      expect(
        await source.evaluate((el) => el.clientWidth < el.scrollWidth),
      ).toBe(phone);
      const added = source.locator('[data-change="added"]');
      const removed = source.locator('[data-change="removed"]');
      for (const [row, sign, color] of [
        [added.first(), "+", green],
        [removed, "−", red],
      ] as const) {
        expect(
          await row
            .getByText(sign, { exact: true })
            .evaluate((el) => getComputedStyle(el).color),
        ).toBe(color);
      }
      const paper = (el: Element) => getComputedStyle(el).backgroundColor;
      expect(await added.first().evaluate(paper)).toBe("rgb(11, 37, 28)");
      expect(await removed.evaluate(paper)).toBe("rgb(52, 23, 31)");
      expect(
        await added
          .last()
          .locator(".select-text")
          .evaluate((el) => {
            const selection = window.getSelection();
            selection?.selectAllChildren(el);
            return selection?.toString();
          }),
      ).toBe("  const tag = '<img src=x>';  ");
      await click(
        mazeCard.getByRole("button", { name: "Скопировать изменения" }),
      );
      expect(await page.locator("body").getAttribute("data-clip")).toBe(maze);
      await advance();
      await editor.getByRole("button", { name: /other\.py/ }).waitFor();
      expect(await opened.evaluate((el) => el.isConnected)).toBe(true);
      expect(await header.getAttribute("aria-expanded")).toBe("true");
      expect(await headers.first().getAttribute("aria-expanded")).toBe("false");
      if (phone) await header.tap();
      else await header.press("Space");
      await source.waitFor({ state: "detached" });
      const grouped = cards.filter({ hasText: "Изменения файлов" });
      await toggle(grouped.locator("button[aria-expanded]"));
      await check(grouped.locator(viewport), "const", dark);
      await check(grouped.locator(viewport), "def", dark);
      await toggle(editor.getByRole("button", { name: /example\.ts/ }));
      await check(
        cards.filter({ hasText: "example.ts" }).locator(viewport),
        "const",
        dark,
      );
      await openChild();
      await check(editor.locator("pre code"), "const", dark);
      expect(await cards.count()).toBe(1);
      expect(await header.getAttribute("aria-expanded")).toBe("false");
      await advance();
      await header.getByText("+3", { exact: true }).waitFor();
      expect(await source.count()).toBe(0);
      await toggle(header);
      await check(source, "const", dark);
      await source.getByText("active", { exact: true }).waitFor();
      const child = await source.elementHandle();
      expect(await mazeCard.getAttribute("aria-busy")).toBe("true");
      await advance();
      await source.getByText("exit", { exact: true }).waitFor();
      expect(await mazeCard.getAttribute("aria-busy")).toBe("false");
      await advance();
      await source.getByText("solved", { exact: true }).waitFor();
      expect(await child.evaluate((el) => el.isConnected)).toBe(true);
      expect(await editor.innerText()).not.toContain("private");
      await page.goto(`${origin}#/settings/settings/appearance`);
      await click(page.getByRole("button", { name: "Светлая", exact: true }));
      await check(source, "const", light);
      for (const [name, keyword] of schemes) {
        await click(page.getByRole("combobox", { name: "Подсветка кода" }));
        await click(page.getByRole("option", { name, exact: true }));
        await check(source, "const", keyword);
        await check(editor.locator("pre code"), "const", keyword);
        for (const row of [added.first(), removed]) {
          await row
            .locator("span[style]")
            .first()
            .waitFor({ state: "attached" });
          const { bg, colors } = await row.evaluate(palette);
          expect(colors.length).toBeGreaterThan(2);
          for (const color of colors)
            expect(contrast(bg, color)).toBeGreaterThanOrEqual(4.5);
        }
      }
      await page.goBack();
      await editor.getByRole("region", { name: /maze\.ts/ }).waitFor();
      expect(await child.evaluate((el) => el.isConnected)).toBe(true);
      expect(await header.getAttribute("aria-expanded")).toBe("true");
      await click(
        mazeCard.getByRole("button", { name: "Скопировать изменения" }),
      );
      expect(await page.locator("body").getAttribute("data-clip")).toBe(
        `${maze}+const active = true;\n+const exit = 3;\n+const solved = true;\n`,
      );
      await back();
      expect(await expanded()).toEqual([false, false, true, true]);
      await toggle(headers.last());
      await openChild();
      await header.waitFor();
      expect(await expanded()).toEqual([true]);
      await advance();
      await headers.nth(2).waitFor();
      expect(await expanded()).toEqual([false, false, true]);
      await toggle(headers.nth(1));
      await toggle(headers.nth(2));
      await back();
      expect(await expanded()).toEqual([false, false, true, false]);
      await toggle(header);
      await openChild();
      await headers.nth(2).waitFor();
      expect(await expanded()).toEqual([false, true, false]);
      await back();
      expect(await expanded()).toEqual([false, true, true, false]);
      await advance();
      await headers.nth(4).waitFor();
      await toggle(headers.nth(3));
      await click(
        editor.getByRole("button", { name: /Запущен подагент.*check_other/ }),
      );
      await editor.getByRole("heading", { name: "check_other" }).waitFor();
      await header.waitFor();
      expect(await expanded()).toEqual([false]);
      await toggle(header);
      await back();
      expect(await expanded()).toEqual([false, true, true, true, false]);
      await openChild();
      await headers.nth(2).waitFor();
      expect(await expanded()).toEqual([false, true, false]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30000);
}
