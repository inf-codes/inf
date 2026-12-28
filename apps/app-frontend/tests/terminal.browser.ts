import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

// Use the packed Expo document, with a controllable host on the other side of
// the production bridge. Tests drive xterm itself, including its escape parser.
async function fixture(page: Page) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html.replace(channelMarker, "term").replace(localeMarker, "en"),
        })
      : route.abort(),
  );
  await page.addInitScript(() => {
    function session(n: number) {
      return {
        id: String(n).padStart(4, "0"),
        title: `Shell ${n}`,
        projectId: null,
        exitCode: null,
      };
    }
    const catalog: Record<string, ReturnType<typeof session>[]> = {
      mac: Array.from({ length: 500 }, (_, i) => session(i + 1)),
      laptop: [],
    };
    let online = true,
      rev = 1;
    let group = "a";
    let holdWrite = false;
    const writes: string[] = [];
    const publish = () => {
      function host(name: string) {
        return {
          online: name !== "mac" || online,
          snapshot: {
            revision: rev,
            plugins: {
              settings: { scope: group.repeat(64), themes: {} },
              terminal: { revision: rev, count: catalog[name].length },
              chats:
                name === "mac"
                  ? [
                      {
                        id: "abc",
                        title: "Test chat",
                        updatedAt: 123,
                        messageCount: 0,
                      },
                    ]
                  : [],
              projects: [
                { id: `${name}-code`, name: `${name} project` },
                ...Array.from({ length: name === "mac" ? 600 : 0 }, (_, i) => ({
                  id: String(i + 1).padStart(32, "0"),
                  name: `${name} service ${i + 1}`,
                })),
              ],
            },
          },
        };
      }
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: { mac: host("mac"), laptop: host("laptop") },
        },
      });
    };
    window.addEventListener("fixture-offline", () => {
      online = false;
      publish();
    });
    window.addEventListener("fixture-online", () => {
      online = true;
      publish();
    });
    window.addEventListener("fixture-close", () => {
      catalog.mac.shift();
      rev++;
      publish();
    });
    window.addEventListener("fixture-group", () => {
      group = group === "a" ? "b" : "a";
      publish();
    });
    window.addEventListener("fixture-hold-write", () => {
      holdWrite = true;
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const msg: PageMessage = JSON.parse(raw);
        if (msg.type === "ready") return publish();
        if (msg.type !== "dispatch") return;
        const { id, target, action } = msg;
        const reply = (Ok: Json) =>
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        if (action.plugin !== "terminal") return reply(null);
        const data = document.body.dataset;
        const {
          id: key,
          cursor,
          projectId,
          title,
          data: bytes,
        } = (action.payload ?? {}) as {
          id: string;
          cursor: number;
          projectId?: string;
          title: string;
          data: string;
        };
        const rows = catalog[target];
        const row = rows.find((item) => item.id === key);
        if (action.action === "list")
          return reply({ items: rows, more: false });
        if (action.action === "read") {
          const body = `\x1b[6n\x1b[32m${target}-${key}\x1b[0m\r\n$ `;
          data.reader = `${target}-${key}`;
          setTimeout(
            () =>
              reply({
                data: btoa(body.slice(cursor)),
                next: body.length,
                end: body.length,
                more: false,
                reset: false,
                cols: 48,
                rows: 8,
                exitCode: null,
              }),
            cursor ? 160 : 60,
          );
          return;
        }
        if (action.action === "resize") return reply(true);
        if (action.action === "write") {
          writes.push(`${target}:${key}:${atob(bytes)}`);
          data.writes = JSON.stringify(writes);
          if (holdWrite) {
            holdWrite = false;
            window.addEventListener("fixture-release", () => reply(true), {
              once: true,
            });
            return;
          }
          return reply(true);
        }
        if (action.action === "open") {
          data.opens = String(Number(data.opens ?? "0") + 1);
          data.created = `${target}-${projectId ?? "home"}`;
          const created = session(rows.length + 1);
          rows.push(created);
          reply(created);
        } else if (action.action === "rename" && row) {
          data.renamed = title;
          row.title = title;
          reply(row);
        } else if (action.action === "close" && row) {
          data.closed = `${target}-${key}`;
          rows.splice(rows.indexOf(row), 1);
          reply(true);
        } else throw Error("unexpected terminal action");
        rev++;
        publish();
      },
    };
  });
  await page.goto(appOrigin);
}

test("a new group using the same terminal IDs cannot inherit session or project actions", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 746 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    await fixture(page);
    const changeGroup = () =>
      page.evaluate(() => window.dispatchEvent(new Event("fixture-group")));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const open = button("Open terminal");
    const sessions = button("All terminals (500)");
    const search = page.getByRole("textbox", { name: "Find a terminal" });
    await open.tap();
    await sessions.tap();
    await search.fill("shell 500");
    await search.press("Enter");
    await page.locator(".xterm-rows").filter({ hasText: "mac-0500" }).waitFor();
    await sessions.tap();
    await search.fill("private query");
    await changeGroup();
    await open.waitFor();
    await search.waitFor({ state: "detached" });
    await open.tap();
    await page.locator(".xterm-rows").filter({ hasText: "mac-0001" }).waitFor();
    await sessions.tap();
    expect(await search.inputValue()).toBe("");
    await button("Rename Shell 1").tap();
    const title = page.getByRole("textbox", { name: "Terminal name" });
    await title.fill("Private session");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-online")),
    );
    expect(await title.inputValue()).toBe("Private session");
    await changeGroup();
    await title.waitFor({ state: "detached" });
    await open.waitFor();
    await open.tap();
    await button("Open in project folder").tap();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await changeGroup();
    await menu.waitFor({ state: "detached" });
    const data = await page.evaluate(() => ({ ...document.body.dataset }));
    expect(data.created).toBeUndefined();
    expect(data.renamed).toBeUndefined();
    expect(data.closed).toBeUndefined();
    await open.tap();
    await button("Open in project folder").tap();
    await menu.waitFor();
    await menu.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await menu
      .getByRole("menuitem", { name: "mac service 600", exact: true })
      .tap();
    await page.locator(".xterm-rows").filter({ hasText: "mac-0501" }).waitFor();
    expect(await page.evaluate(() => document.body.dataset.opens)).toBe("1");
    expect(await page.evaluate(() => document.body.dataset.created)).toBe(
      `mac-${"600".padStart(32, "0")}`,
    );
  } finally {
    await browser.close();
  }
}, 20000);

test("queued input survives folding but stops at a device group change", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(4500);
    await fixture(page);
    const signal = (name: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
    const open = page.getByRole("button", { name: "Open terminal" });
    const screen = page.locator(".xterm-rows").filter({ hasText: "mac-0001" });
    const terminal = page.locator(".xterm-helper-textarea");
    const writes = (count: number) =>
      page.waitForFunction(
        (count) =>
          JSON.parse(document.body.dataset.writes ?? "[]").length >= count,
        count,
      );
    await open.click();
    await screen.waitFor();
    await signal("fixture-hold-write");
    await terminal.pressSequentially("abc");
    await writes(1);
    await page.keyboard.press("Control+Backquote");
    await open.waitFor();
    await signal("fixture-release");
    await writes(2);
    await open.click();
    await screen.waitFor();
    await signal("fixture-hold-write");
    await terminal.pressSequentially("xyz");
    await writes(3);
    await signal("fixture-group");
    await open.waitFor();
    await signal("fixture-release");
    await open.click();
    await screen.waitFor();
    await terminal.press("k");
    await writes(4);
    expect(
      await page.evaluate(() =>
        JSON.parse(document.body.dataset.writes ?? "[]"),
      ),
    ).toEqual(["mac:0001:a", "mac:0001:bc", "mac:0001:x", "mac:0001:k"]);
  } finally {
    await browser.close();
  }
}, 18000);

test("global terminal survives chat changes, supports mobile controls and never misroutes input", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 746 },
      hasTouch: true,
      isMobile: true,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.setDefaultTimeout(4500);
    await fixture(page);
    const dock = page.locator("[data-terminal]");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const draft = page.locator("[data-chat-composer] textarea");
    const terminal = page.locator(".xterm-helper-textarea");
    const displayed = async (text: string) =>
      page.locator(".xterm-rows").filter({ hasText: text }).waitFor();
    const dataset = async () =>
      page.locator("body").evaluate((el) => ({ ...el.dataset }));
    await draft.fill("Keep me");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 680 });
      const launch = page.locator("[data-chat-destination] [data-terminal]");
      await launch.waitFor();
      expect(await page.locator(".terminal-toolbar").count()).toBe(0);
      expect(
        await launch.evaluate((el) => {
          const { left, right, top, bottom, width, height } =
            el.getBoundingClientRect();
          return (
            width >= 44 &&
            height >= 44 &&
            right <= innerWidth &&
            el.contains(
              document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
            )
          );
        }),
      ).toBe(true);
    }
    await button("Open terminal").tap();
    await displayed("mac-0001");
    const wordmark = page.locator(".inf-wordmark");
    expect(await wordmark.isVisible()).toBe(true);
    expect((await dataset()).created).toBeUndefined();
    expect((await dataset()).writes).toBeUndefined();
    await button("Show keyboard").tap();
    await page.keyboard.type("ls");
    await page.keyboard.press("Enter");
    await button("Ctrl C").tap();
    await page.waitForFunction(() =>
      document.body.dataset.writes?.includes("\\u0003"),
    );
    const writes: string[] = JSON.parse((await dataset()).writes ?? "[]");
    expect(writes.every((s) => s.startsWith("mac:0001:"))).toBe(true);
    expect(writes.map((s) => s.slice(9)).join("")).toBe("ls\r\x03");

    await page.setViewportSize({ width: 320, height: 480 });
    await wordmark.waitFor({ state: "hidden" });
    expect(await dock.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    await button("Maximize terminal").tap();
    expect(await draft.isVisible()).toBe(false);
    await button("Restore chat").tap();
    expect(await draft.inputValue()).toBe("Keep me");
    await page.setViewportSize({ width: 1200, height: 800 });
    await wordmark.waitFor();
    const grip = dock.getByRole("slider");
    const initialHeight = await dock.evaluate((el) => el.clientHeight);
    await grip.press("ArrowUp");
    expect(await dock.evaluate((el) => el.clientHeight)).toBeGreaterThan(
      initialHeight,
    );
    await page.getByText("Test chat", { exact: true }).first().click();
    await displayed("mac-0001");
    await page.keyboard.press("Control+Backquote");
    await button("Open terminal").waitFor();
    expect(await terminal.count()).toBe(0);
    expect(
      await button("Open terminal").evaluate(
        (el) => el === document.activeElement,
      ),
    ).toBe(true);
    expect(
      await button("Open terminal").getAttribute("aria-description"),
    ).toContain("Shell 1");
    expect((await dataset()).closed).toBeUndefined();
    await page.keyboard.press("Control+Backquote");
    await displayed("mac-0001");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-offline")),
    );
    await dock.getByText("mac is offline").waitFor();
    expect(await terminal.count()).toBe(0);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-online")),
    );
    await displayed("mac-0001");
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-close")));
    await dock.getByText("Another device closed this terminal.").waitFor();
    expect(await terminal.count()).toBe(0);
    expect((await dataset()).reader).toBe("mac-0001");

    await button("All terminals (499)").click();
    const search = page.getByRole("textbox", { name: "Find a terminal" });
    expect(
      await page.getByRole("button", { name: /^Rename Shell / }).count(),
    ).toBeLessThan(80);
    const results = page.getByRole("dialog").locator("[data-list-viewport]");
    await results.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await button("Rename Shell 500").waitFor();
    await page.waitForFunction(() => {
      const box = document.querySelector("[data-list-viewport]");
      if (!box) return false;
      return box.scrollHeight - box.clientHeight - box.scrollTop <= 1;
    });
    expect(
      await page.getByRole("button", { name: /^Rename Shell / }).count(),
    ).toBeLessThan(80);
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await search.fill("shell 500");
    await search.press("Enter");
    await displayed("mac-0500");
    await page.setViewportSize({ width: 390, height: 746 });
    await button("Open in project folder").tap();
    const menu = page.getByRole("menu");
    await menu.getByText("mac project").waitFor();
    expect(await menu.getByRole("menuitem").count()).toBeLessThan(80);
    await menu.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await menu
      .getByRole("menuitem", { name: "mac service 600", exact: true })
      .tap();
    expect((await dataset()).created).toBe(`mac-${"600".padStart(32, "0")}`);
    await dock.locator(".terminal-host").tap();
    await page.getByRole("menuitem", { name: /laptop/ }).tap();
    await button("Open in project folder").tap();
    await page.getByRole("menuitem", { name: /laptop project/ }).tap();
    await displayed("laptop-0001");
    expect((await dataset()).created).toBe("laptop-laptop-code");
    await button("All terminals (1)").tap();
    await button("Rename Shell 1").tap();
    await page.getByRole("textbox", { name: "Terminal name" }).fill("Compile");
    await button("Save").tap();
    await dock.locator(".terminal-switch").getByText("Compile").waitFor();
    await button("All terminals (1)").tap();
    await button("Close Compile").tap();
    await button("Cancel").tap();
    expect((await dataset()).closed).toBeUndefined();
    await button("All terminals (1)").tap();
    await button("Close Compile").tap();
    await button("Close terminal").tap();
    await page
      .locator("body[data-closed=laptop-0001]")
      .waitFor({ state: "attached" });
    await page.keyboard.press("Control+Shift+Backquote");
    await displayed("laptop-0001");
    expect((await dataset()).created).toBe("laptop-home");
    expect((await dataset()).writes).toBe(JSON.stringify(writes));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
