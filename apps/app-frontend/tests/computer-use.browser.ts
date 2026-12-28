import { expect, test } from "bun:test";
import { chromium, type Locator, type Page } from "playwright-core";
import en from "../../../plugins/computer-use/locales/en.json";
import ru from "../../../plugins/computer-use/locales/ru.json";
import copy from "./fixtures/automations.ru.json";
import { calls, change, hasDesktop, setup } from "./fixtures/computer-use";

const executablePath = process.env.INF_COMPUTER_USE_TEST_CHROMIUM;

async function withPage(
  width: number,
  run: (page: Page) => Promise<void>,
  locale = "ru",
) {
  const mobile = width < 600;
  const browser = await chromium.launch(
    executablePath ? { executablePath } : { channel: "chrome" },
  );
  try {
    const page = await browser.newPage({
      locale: locale === "ru" ? "ru-RU" : "en-US",
      viewport: { width, height: width < 350 ? 640 : 844 },
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await setup(page, mobile, locale);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}

function ui(page: Page, touch: boolean) {
  const main = page.locator("main:visible").last();
  const button = (name: string) =>
    main.getByRole("button", { name, exact: true });
  const box = (name: string) =>
    main.getByRole("checkbox", { name, exact: true });
  const use = (locator: Locator) => (touch ? locator.tap() : locator.click());
  async function pick(name: string, option: string) {
    await use(main.getByRole("combobox", { name, exact: true }));
    await use(page.getByRole("option", { name: option }).first());
  }
  async function fits() {
    const result = await main.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return Array.from(
        element.querySelectorAll("button, [role=combobox], [role=checkbox]"),
      )
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.width &&
            (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
          );
        })
        .map((el) => el.getAttribute("aria-label") ?? el.textContent);
    });
    expect(result).toEqual([]);
  }
  return { main, button, box, use, pick, fits };
}

for (const width of [1280, 390, 320]) {
  const touch = width < 600;
  test.skipIf(!touch && !hasDesktop)(
    `production Computer Use at ${width}px scopes setup and one-time decisions to the selected owner`,
    async () =>
      withPage(width, async (page) => {
        const { main, button, box, use, pick, fits } = ui(page, touch);
        await button(ru.install).waitFor();
        expect(await calls(page)).toEqual([]);
        await fits();
        if (touch) {
          expect(
            (await button(ru.install).boundingBox())?.height,
          ).toBeGreaterThanOrEqual(40);
          await use(button(ru.install));
        } else {
          await button(ru.install).focus();
          await page.keyboard.press("Enter");
        }
        await main.getByRole("progressbar").waitFor();
        expect(await main.getByRole("progressbar").getAttribute("value")).toBe(
          "42",
        );
        expect(await calls(page)).toEqual([
          {
            target: "mac",
            action: "install",
            payload: { owner: "mac", scope: "scope-mac" },
          },
        ]);
        await change(page, "failed");
        await main.getByText(ru.error.checksum).waitFor();
        await use(button(ru.retry));
        await change(page, "permissions");
        await main.getByText(ru.denied).waitFor();
        await fits();
        await use(button(ru.recheck));
        await main
          .getByText(ru.phase.checking, { exact: false })
          .first()
          .waitFor();
        await change(page, "ready");
        await pick(ru.chat, copy.chat);
        await pick(ru.provider, "ACP");
        await main.getByText(ru.unsupportedRoute).waitFor();
        expect(await button(ru.connect).count()).toBe(0);
        await pick(ru.provider, "Codex");
        await pick(ru.route, ru.off);
        await main.getByText(ru.offHint).waitFor();
        expect(await button(ru.connect).count()).toBe(0);
        await pick(ru.route, ru.force);
        await main.getByText(ru.driverRoute).waitFor();
        await use(button(ru.show));
        await pick(ru.chooseWindow, "Calculator");
        expect(await button(ru.connect).isDisabled()).toBe(true);
        await use(box(ru.tool.click));
        await main.getByText(ru.needsRead).waitFor();
        expect(await button(ru.connect).isDisabled()).toBe(true);
        await use(box(ru.tool.read));
        await fits();
        await use(button(ru.connect));
        await change(page, "approval");
        await main.getByText("7", { exact: true }).waitFor();
        expect(
          await calls(page).then(
            (rows) => rows.find((row) => row.action === "connect")?.payload,
          ),
        ).toEqual({
          owner: "mac",
          scope: "scope-mac",
          mode: "window",
          chatId: "sample",
          provider: "codex",
          tools: ["click", "read"],
          target: "window-1",
          route: "driver",
        });
        await fits();
        await use(button(ru.allow));
        await button(ru.allow).waitFor({ state: "detached" });
        expect(
          (await calls(page))
            .filter((row) => row.action === "decide")
            .map((row) => row.payload),
        ).toEqual([
          {
            owner: "mac",
            scope: "scope-mac",
            id: "access",
            chatId: "sample",
            ticket: "one",
            allow: true,
            proof: "user-reviewed",
          },
        ]);
        await use(button(ru.pause));
        await use(button(ru.resume));
        await change(page, "approval");
        await use(button(ru.reject));
        await use(button(ru.disconnect));
        await button(ru.show).waitFor();
        await use(button(ru.tab));
        await use(button(ru.export));
        await main
          .getByText("groups/test/mac/computer-use/extension")
          .waitFor();
        await use(box(ru.tool.tabRead));
        await use(button(ru.pair));
        await main.getByText("synthetic-code").waitFor();
        await fits();
        await use(button(ru.disconnect));
        await change(page, "offline");
        await main
          .getByText(ru.offlineHint.split("{{")[0], { exact: false })
          .waitFor();
        expect(await button(ru.install).count()).toBe(0);
        await pick(ru.computer, "lab");
        await use(button(ru.install));
        expect((await calls(page)).at(-1)).toEqual({
          target: "lab",
          action: "install",
          payload: { owner: "lab", scope: "scope-lab" },
        });
        await change(page, "disable");
        await button(ru.install).waitFor({ state: "detached" });
      }),
    40000,
  );
}

test(
  "Codex retains old sessions and requires a deliberate empty chat for new tools",
  async () =>
    withPage(360, async (page) => {
      const { main, button, use, pick, fits } = ui(page, true);
      await change(page, "old");
      await change(page, "ready");
      await pick(ru.chat, copy.chat);
      await pick(ru.provider, "Codex");
      await main.getByText(ru.oldCodex).waitFor();
      expect(await button(ru.show).count()).toBe(0);
      expect((await calls(page)).map((row) => row.action)).toEqual(["route"]);
      await use(button(ru.newChat));
      await button(ru.show).waitFor();
      await fits();
      expect((await calls(page)).map((row) => row.action)).toEqual([
        "route",
        "new-chat",
        "route",
      ]);
      expect((await calls(page)).at(-1)?.payload.chatId).toBe("fresh");
    }),
  15000,
);

test(
  "the English mobile page never retries an uncertain install",
  async () =>
    withPage(
      360,
      async (page) => {
        const { main, button, use, fits } = ui(page, true);
        await main
          .getByRole("heading", { name: "Computer Use", exact: true })
          .waitFor();
        await change(page, "unknown");
        await use(button(en.install));
        await main.getByText(en.unknown).waitFor();
        await use(button(en.refresh));
        expect((await calls(page)).map((row) => row.action)).toEqual([
          "install",
          "status",
        ]);
        await fits();
      },
      "en",
    ),
  15000,
);
