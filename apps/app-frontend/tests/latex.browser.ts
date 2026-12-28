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
import tasks from "../../../plugins/automations/locales/ru.json";
import renderer from "../../../plugins/chat-renderer/locales/ru.json";
import tauri from "../../app-desktop/src-tauri/tauri.conf.json";
import { openFixture } from "./fixtures/automations";
import copy from "./fixtures/automations.ru.json";

const question =
  "Find $x_1$ and $x_2$. Check \x60[File #1] $z$\x60 and [File #2].";
const answer = [
  "Start $x_i^2$ and \\(y=2\\).",
  "\\[\\begin{bmatrix}g_1\\\\g_2\\\\g_3\\end{bmatrix}\\]",
  `$$${"x_i+".repeat(45)}x_n$$`,
  "Use \x60$z$\x60, pay $5 to $10. [Link $x$](https://example.test/)",
  "\\(\\unknown{x}\\) and $\\href{https://example.test}{bad}$",
].join("\n\n");

function mockClipboard() {
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text: string) => {
        document.body.dataset.clip = text;
      },
    },
  });
}

async function open(
  page: Page,
  phone: boolean,
  errors: string[],
  scope?: "owner" | "peers",
) {
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (log) => {
    if (log.type() === "error") errors.push(log.text());
  });
  const origin = phone ? appOrigin : "https://tauri.localhost/";
  const html = phone
    ? (require("../dist-mobile/page.js") as string)
        .replace(channelMarker, "math")
        .replace(localeMarker, "ru")
    : "";
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (phone && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (
      !phone &&
      url.origin === new URL(origin).origin &&
      /^\/(?:assets\/.+|favicon\.svg)?$/.test(url.pathname)
    )
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
        headers: { "Content-Security-Policy": tauri.app.security.csp },
      });
    errors.push("Unexpected resource request");
    return route.abort();
  });
  await page.addInitScript(mockClipboard);
  await page.addInitScript(
    ({ question, answer, phone, scope }) => {
      const now = Date.now();
      const messages = [question, answer].map((text, i) => ({
        id: i + 1,
        role: i ? "assistant" : "user",
        text,
        createdAt: now,
        attachments: i
          ? []
          : [{ id: "a", name: "note.txt", size: 1, mimeType: "text/plain" }],
      }));
      const chats = [
        {
          id: "chat",
          title: "Math",
          updatedAt: now,
          messageCount: messages.length,
        },
      ];
      const manifest = {
        id: "latex",
        title: "LaTeX",
        api: 1,
        slot: "chat-renderer.text",
        methods: [],
        calls: [],
        version: "1.0.0",
      };
      let choice = 0;
      let status = "disabled";
      let revision = 0;
      let group = "a";
      let live = "";
      let channel: { onmessage(view: NetworkView): void };
      function publish(sameRevision = false) {
        if (!sameRevision) revision++;
        const settings = { scope: group.repeat(64) };
        const peer = {
          online: true,
          snapshot: { revision, plugins: { settings } },
        };
        const latex = {
          manifest,
          writer: "mac",
          revision: choice,
          status,
          required: false,
          digest: null,
        };
        const turn = {
          id: "live",
          status: "running",
          provider: "demo",
          text: live,
        };
        const turns: Json = live ? { chat: turn } : {};
        const plugins = {
          chats,
          ...(scope === "owner" && { settings }),
          providers: { items: [], turns },
          plugins: { latex },
        };
        const view = {
          local: phone ? null : "mac",
          ...(phone && { phoneId: "phone" }),
          nodes: {
            mac: { online: true, snapshot: { revision, plugins } },
            ...(scope === "peers" && { linux: peer, laptop: peer }),
          },
        };
        if (phone) window.__infReceive?.({ type: "view", view });
        else channel.onmessage(view);
      }
      function dispatch(action: Action): Json {
        if (action.action === "attachment") return { data: "eA==" };
        if (action.action === "messages") {
          if (!scope) return { messages, hasMore: false };
          const text = group === "a" ? "$x_{12345}=7$" : "$y_{54321}=8$";
          return {
            messages: [messages[0], { ...messages[1], text }],
            hasMore: false,
          };
        }
        if (scope) document.body.dataset.action = action.action;
        if (
          action.plugin === "plugins" &&
          (action.payload as { id: string }).id === "latex"
        ) {
          status = action.action === "disable" ? "disabled" : "enabled";
          choice++;
          publish();
        }
        return null;
      }
      window.addEventListener("stream", (e) => {
        live = (e as CustomEvent<string>).detail;
        publish();
      });
      window.addEventListener("scope", () => {
        group = group === "a" ? "b" : "a";
        publish(true);
      });
      if (phone) {
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") publish();
            if (message.type !== "dispatch") return;
            const { id, action } = message;
            window.__infReceive?.({
              type: "response",
              id,
              result: { Ok: dispatch(action) },
            });
          },
        };
      } else {
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            async invoke(
              cmd: string,
              args: { onUpdate: typeof channel; action: Action },
            ) {
              if (cmd === "subscribe") {
                channel = args.onUpdate;
                publish();
              }
              return cmd === "dispatch" ? dispatch(args.action) : null;
            },
          },
        });
      }
    },
    { question, answer, phone, scope },
  );
  await page.goto(origin);
  if (phone)
    await page.getByRole("button", { name: "Показать боковую панель" }).tap();
  const chat = page.getByText("Math", { exact: true }).first();
  await chat.waitFor();
  // The phone document includes the font data, but no face should be
  // activated until the first equation. Desktop loads the CSS on demand.
  const faces = await page.evaluate(() =>
    [...document.fonts]
      .filter((font) => font.family.startsWith("KaTeX_"))
      .map((font) => font.status),
  );
  expect(faces).toEqual(phone ? Array(20).fill("unloaded") : []);
  await chat.click();
}

async function scroll(formula: Locator, phone: boolean) {
  const page = formula.page();
  await formula.scrollIntoViewIfNeeded();
  expect(
    await formula.evaluate(
      (el) =>
        el.scrollWidth > el.clientWidth &&
        document.body.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (phone) {
    const session = await page.context().newCDPSession(page);
    const box = await formula.boundingBox();
    if (!box) throw new Error("Equation hidden");
    const y = box.y + box.height / 2;
    const x = box.x + box.width - 15;
    // Listen before touching the equation. During a fling Chromium can
    // consume the next tap to stop the scroll instead of activating Copy.
    const swipe = await formula.evaluateHandle((node) => {
      const state = { ended: false };
      node.addEventListener(
        "scrollend",
        () => {
          state.ended = true;
        },
        { once: true },
      );
      return state;
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let i = 1; i <= 6; i++)
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x - i * 25, y }],
      });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await session.detach();
    await page.waitForFunction((state) => state.ended, swipe);
    await swipe.dispose();
  } else {
    await formula.getByRole("button").press("ArrowRight");
  }
  await page.waitForFunction(
    (node) => node.scrollLeft > 0,
    await formula.elementHandle(),
  );
}

for (const phone of [false, true]) {
  const pageOptions = {
    viewport: phone
      ? { width: 320, height: 640 }
      : { width: 1100, height: 760 },
    hasTouch: phone,
    isMobile: phone,
    locale: "ru",
    reducedMotion: "reduce",
  } as const;

  test(`LaTeX in the packaged ` +
    (phone ? "WebView" : "desktop UI"), async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        ...pageOptions,
        locale: phone ? "ru" : "en",
      });
      const errors: string[] = [];
      await open(page, phone, errors);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const activate = (loc: Locator) =>
        phone ? loc.tap() : loc.press("Enter");
      const editor = page.locator("[data-chat-composer] textarea");
      const user = page.locator("article[data-from=user]").first();
      const reply = page.locator("article[data-from=assistant]").first();
      const quote = button(phone ? "Цитировать" : "Quote");
      await reply.locator(".katex").nth(3).waitFor();
      expect(await user.locator(".katex").count()).toBe(2);
      const label = phone ? "Файл #1" : "File #1";
      expect(await user.locator('span[title="note.txt"]').textContent()).toBe(
        label,
      );
      expect(await user.textContent()).toContain(
        `${label} $z$\x60 and [File #2]`,
      );
      expect(await reply.locator("math").count()).toBe(4);
      expect(await reply.locator("mtr").count()).toBe(3);
      expect(await reply.locator(".katex-error, img").count()).toBe(0);
      expect(await reply.locator("code").textContent()).toBe("$z$");
      expect(await reply.locator("a").allTextContents()).toEqual(["Link $x$"]);
      expect(await reply.textContent()).toContain("$5 to $10");
      expect(await reply.textContent()).toContain(
        answer.split("\n\n").at(-1) ?? "",
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(
        await page.evaluate(() =>
          [...document.fonts].some(
            (face) => face.family === "KaTeX_Main" && face.status === "loaded",
          ),
        ),
      ).toBe(true);
      await scroll(reply.locator(".inf-latex-display").last(), phone);
      await activate(button(phone ? "Скопировать ответ" : "Copy response"));
      expect(await page.locator("body").getAttribute("data-clip")).toBe(answer);

      await editor.fill("Draft $w$");
      for (const enabled of [false, true]) {
        await activate(button(phone ? "Плагины" : "Plugins"));
        await page.getByRole("searchbox").fill("latex");
        await page.locator('[data-icon="sigma"]').first().waitFor();
        const toggle = page.getByRole("switch", {
          name: "LaTeX",
          checked: !enabled,
        });
        if (phone) await toggle.tap();
        else await toggle.press("Space");
        await page
          .getByRole("switch", { name: "LaTeX", checked: enabled })
          .waitFor();
        await activate(button(phone ? "Назад" : "Back"));
        await editor.waitFor();
        if (enabled) await reply.locator(".katex").nth(3).waitFor();
        else {
          expect(await page.locator(".katex").count()).toBe(0);
          expect(await user.textContent()).toContain(
            question.replace("[File #1]", label),
          );
        }
        await page.evaluate(() => {
          document.body.dataset.clip = "";
        });
        await activate(button(phone ? "Скопировать ответ" : "Copy response"));
        expect(await page.locator("body").getAttribute("data-clip")).toBe(
          answer,
        );
        expect(await editor.inputValue()).toBe("Draft $w$");
      }

      const source = reply.locator(".inf-latex-source").first();
      const select = user
        .getByRole("button", {
          name: phone ? "Выделить формулу" : "Select formula",
        })
        .first();
      await editor.fill("w".repeat(4090));
      await activate(select);
      await quote.waitFor();
      expect(await quote.isDisabled()).toBe(true);
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await quote.waitFor({ state: "hidden" });
      await editor.fill("Draft $w$");
      await activate(select);
      await quote.waitFor();
      expect(await quote.locator('[data-icon="quotes"]').count()).toBe(1);
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toBe("\\(x_1\\)");
      await source.evaluate((node) => {
        const text = node.firstChild;
        if (!text) throw new Error("Missing selectable source");
        document.getSelection()?.setBaseAndExtent(text, 4, text, 1);
      });
      await page.waitForFunction(
        () => document.getSelection()?.toString() === "\\(x_i^2\\)",
      );
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toBe("\\(x_i^2\\)");
      const selected = await reply
        .locator("p")
        .first()
        .evaluate((p) => {
          const end = p.querySelector(".inf-latex-source")?.firstChild;
          if (!p.firstChild || !end)
            throw new Error("Missing selectable range");
          document.getSelection()?.setBaseAndExtent(p.firstChild, 0, end, 3);
          const data = new DataTransfer();
          document.body.dispatchEvent(
            new ClipboardEvent("copy", {
              bubbles: true,
              cancelable: true,
              clipboardData: data,
            }),
          );
          return data.getData("text/plain");
        });
      expect(selected).toBe("Start \\(x_i^2\\)");
      await activate(quote);
      expect(await editor.inputValue()).toBe(
        "Draft $w$\n> Start \\(x_i^2\\)\n\n",
      );
      const previous = await source.elementHandle();
      const stream = (text: string) =>
        page.evaluate(
          (detail) =>
            window.dispatchEvent(new CustomEvent("stream", { detail })),
          text,
        );
      const openMath = "Next $a_i + (T)";
      await stream(openMath);
      await page.getByText(openMath, { exact: true }).waitFor();
      const live = page.locator("article[data-from=assistant]").last();
      expect(await live.locator(".katex").count()).toBe(0);
      await stream(`${openMath}$`);
      const stable = await live.locator(".katex").first().elementHandle();
      await activate(live.locator(".inf-latex-source"));
      await quote.waitFor();
      await stream(`${openMath}$ and $b$`);
      await live.locator(".katex").nth(1).waitFor();
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toBe("\\(a_i + (T)\\)");
      expect(await stable.evaluate((node) => node.isConnected)).toBe(true);
      expect(await previous.evaluate((node) => node.isConnected)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20_000);

  test("LaTeX retires a focused quote on a group change on " +
    (phone ? "phone" : "desktop"), async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      for (const scope of ["owner", "peers"] as const) {
        const page = await browser.newPage(pageOptions);
        const errors: string[] = [];
        await open(page, phone, errors, scope);
        const editor = page.locator("[data-chat-composer] textarea");
        const source = page.locator(
          "article[data-from=assistant] .inf-latex-source",
        );
        const quote = page.getByRole("button", { name: "Цитировать" });
        const focused = () =>
          quote.evaluate((el) => el === document.activeElement);
        async function focusQuote() {
          await source.focus();
          await source.evaluate(({ firstChild }) => {
            if (!firstChild) throw new Error("Missing selectable formula");
            document
              .getSelection()
              ?.setBaseAndExtent(firstChild, 3, firstChild, 6);
          });
          await quote.waitFor();
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          expect(await focused()).toBe(true);
        }
        await editor.fill("Draft");
        await focusQuote();
        await page.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent("stream", { detail: "Next token" }),
          ),
        );
        await page.getByText("Next token", { exact: true }).waitFor();
        expect(await focused()).toBe(true);
        expect(
          await page.evaluate(() => document.getSelection()?.toString()),
        ).toBe("\\(x_{12345}=7\\)");

        // The bridge, node, chat, phone and revision are unchanged. Check
        // the first frame of the new history, before moving focus again.
        async function changeGroup(formula: string, expected: string) {
          const firstFrame = await source.evaluate(async (previous) => {
            const button = document.activeElement;
            window.dispatchEvent(new Event("scope"));
            for (let frame = 0; frame < 30 && previous.isConnected; frame++)
              await new Promise(requestAnimationFrame);
            return {
              retired:
                !previous.isConnected &&
                !button?.isConnected &&
                !document.querySelector('[data-icon="quotes"]'),
              draft: document.querySelector<HTMLTextAreaElement>(
                "[data-chat-composer] textarea",
              )?.value,
            };
          });
          expect(firstFrame).toEqual({ retired: true, draft: expected });
          await page.keyboard.press("Enter");
          await source.filter({ hasText: formula }).waitFor();
          await editor.focus();
          expect(await quote.count()).toBe(0);
          expect(await editor.inputValue()).toBe(expected);
          expect(
            await page.locator("body").getAttribute("data-action"),
          ).toBeNull();
        }
        await changeGroup("54321", "");
        await editor.fill("Other");
        await focusQuote();
        await quote.press("Enter");
        const other = "Other\n> \\(y_{54321}=8\\)\n\n";
        expect(await editor.inputValue()).toBe(other);
        await focusQuote();
        await changeGroup("12345", "Draft");
        await focusQuote();
        await quote.press("Enter");
        const original = "Draft\n> \\(x_{12345}=7\\)\n\n";
        expect(await editor.inputValue()).toBe(original);
        await focusQuote();
        await changeGroup("54321", other);
        await focusQuote();
        await changeGroup("12345", original);
        expect(errors).toEqual([]);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  test("LaTeX keeps saved Codex notices and patches across virtual rows on " +
    (phone ? "phone" : "desktop"), async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage(pageOptions);
      page.setDefaultTimeout(5000);
      await page.addInitScript(mockClipboard);
      const payload = '{"display_automation":{"automation_id":"Automation_1"}}';
      const marker = phone
        ? `genui ${payload}`
        : `\ue200genui\ue202${payload}\ue201`;
      const reply = [
        "🧭 $t_1=120$",
        "",
        "\x60\x60\x60diff",
        "-$x$",
        "+$y$",
        "\x60\x60\x60",
        "",
        `${copy.promise} \\(t_2=2\\)`,
        marker,
      ].join("\n");
      await openFixture(page, phone, false, {
        prompt: copy.greeting,
        reply,
        history: true,
        providerKind: "codex",
      });
      const activate = (loc: Locator) =>
        phone ? loc.tap() : loc.press("Enter");
      const view = page.getByRole("region", { name: renderer.messages });
      await view.locator("li[aria-posinset='20']").waitFor();
      await view.press("Home");
      await activate(view.getByRole("button", { name: renderer.earlier }));
      await view.locator("li[aria-setsize='40']").first().waitFor();
      await view.press("Home");
      const row = view.locator("li[aria-posinset='2']");
      const notice = row.getByText(tasks.external.title);
      const patch = row.locator(
        '[data-slot="file-diff"] button[aria-expanded]',
      );
      const source = row.getByText(marker, { exact: true });
      await notice.waitFor();
      await row.locator("math").nth(1).waitFor();
      await activate(patch);
      await activate(row.getByText(tasks.external.source));
      await source.waitFor();
      await view.press("End");
      await row.waitFor({ state: "detached" });
      await view.press("Home");
      await notice.waitFor();
      await source.waitFor();
      expect(await patch.getAttribute("aria-expanded")).toBe("true");
      expect(await row.locator(".inf-latex-source").allTextContents()).toEqual([
        "\\(t_1=120\\)",
        "\\(t_2=2\\)",
      ]);
      await activate(row.getByRole("button", { name: copy.copy, exact: true }));
      const body = page.locator("body");
      expect(await body.getAttribute("data-clip")).toBe(reply);
      expect(await body.getAttribute("data-first-reads")).toBe("1");
      expect(await body.getAttribute("data-writes")).toBeNull();
      expect(await body.getAttribute("data-proposals")).toBeNull();
    } finally {
      await browser.close();
    }
  }, 20_000);
}
