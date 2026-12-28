import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium } from "playwright-core";

test("the model picker stays in the chat when the vertical bar moves", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "picker")
    .replace(localeMarker, "ru");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 951, height: 669 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript(() => {
      const agent = {
        id: "codex",
        name: "Codex",
        kind: "codex",
        enabled: true,
        available: true,
      };
      const model = {
        id: "example",
        name: "Example Model",
        default: true,
        efforts: ["low", "high"],
        serviceTiers: ["default", "fast"],
      };
      const models = [
        model,
        ...Array.from({ length: 240 }, (_, index) => ({
          ...model,
          id: `test-${index}`,
          name: `Test ${index}`,
          default: false,
        })),
      ];
      let delayRefresh = false;
      window.addEventListener("delay-refresh", () => {
        delayRefresh = true;
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") {
            const plugins = {
              chats: [],
              providers: { items: [agent], turns: {} },
            };
            const mac = { online: true, snapshot: { revision: 1, plugins } };
            window.__infReceive?.({
              type: "view",
              view: { local: null, nodes: { mac } },
            });
          } else if (message.type === "dispatch") {
            const reply = () =>
              window.__infReceive?.({
                type: "response",
                id: message.id,
                result: {
                  Ok: message.action.action === "models" ? models : [],
                },
              });
            if (message.action.action === "models" && delayRefresh) {
              delayRefresh = false;
              window.addEventListener("models-ready", reply, { once: true });
            } else reply();
          }
        },
      };
    });
    await page.goto(appOrigin);
    const bar = (edge: "left" | "right", inset: number, division?: number) =>
      page.evaluate(
        (placement) => window.__infReceive?.({ type: "bar", placement }),
        {
          edge,
          inset,
          division,
          offset: 12,
          width: 48,
          top: 120,
          bottom: 20,
        },
      );
    await bar("right", 84);
    const button = page.getByRole("button", { name: /^Выбрать модель/ });
    await button.tap();
    const picker = page.locator('[data-slot="popover-content"]');
    await picker.getByText("Example Model").waitFor();
    const check = async () =>
      page.waitForFunction(
        (trigger) => {
          const bounds = trigger.closest("main")?.getBoundingClientRect();
          const menu = document
            .querySelector('[data-slot="popover-content"]')
            ?.getBoundingClientRect();
          if (!bounds || !menu) return false;
          const anchor = trigger.getBoundingClientRect();
          const center = anchor.left + anchor.width / 2;
          return (
            menu.left >= bounds.left &&
            menu.right <= bounds.right &&
            menu.left < center &&
            center < menu.right &&
            menu.top >= bounds.top &&
            Math.abs(anchor.top - menu.bottom - 10) < 1
          );
        },
        await button.elementHandle(),
      );
    await check();
    await bar("left", 76);
    await check();
    await bar("right", 84, 480);
    await check();
    await bar("right", 104, 480);
    await check();
    const refresh = picker.getByRole("button", {
      name: "Обновить список моделей",
    });
    await page.evaluate(() => window.dispatchEvent(new Event("delay-refresh")));
    await refresh.tap();
    expect(await refresh.isDisabled()).toBe(true);
    expect(await picker.getByText("Example Model").isVisible()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("models-ready")));
    await picker
      .locator('button[title="Обновить список моделей"]:enabled')
      .waitFor();
    const search = picker.getByRole("searchbox");
    const active = () =>
      page.evaluate(() => (document.activeElement as HTMLElement)?.title);
    await search.press("ArrowDown");
    expect(await active()).toBe("Example Model");
    await page.keyboard.press("End");
    expect(await active()).toBe("Test 239");
    await page.keyboard.press("ArrowDown");
    expect(await active()).toBe("Example Model");
    await page.keyboard.press("ArrowUp");
    expect(await active()).toBe("Test 239");
    await page.keyboard.press("Home");
    expect(await active()).toBe("Example Model");
    await picker.getByText("Example Model").tap();
    await picker.waitFor({ state: "hidden" });
    expect(await button.getAttribute("aria-label")).toContain("Example Model");
    await page.setViewportSize({ width: 480, height: 750 });
    await button.tap();
    const sheet = page.locator('[data-slot="sheet-content"]');
    await sheet.getByText("Example Model").waitFor();
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().right)).toBe(
      480 - 104,
    );
    await bar("left", 76);
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().left)).toBe(
      76,
    );
    await page.evaluate(() =>
      window.__infReceive?.({ type: "bar", placement: { edge: "none" } }),
    );
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().width)).toBe(
      480,
    );
    const filter = sheet.getByRole("searchbox");
    await filter.fill("codex 238");
    await filter.press("Home");
    expect(await filter.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await filter.evaluate((el) =>
      (el as HTMLInputElement).setSelectionRange(3, 3),
    );
    await filter.press("ArrowLeft");
    expect(
      await filter.evaluate((el) => (el as HTMLInputElement).selectionStart),
    ).toBe(2);
    await filter.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    expect(await sheet.isVisible()).toBe(true);
    await filter.press("Enter");
    await sheet.waitFor({ state: "hidden" });
    expect(await button.getAttribute("aria-label")).toContain("Test 238");
  } finally {
    await browser.close();
  }
}, 20000);
