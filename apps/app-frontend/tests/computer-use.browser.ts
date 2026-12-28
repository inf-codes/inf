import { expect, test } from "bun:test";
import { chromium, type Locator, type Page } from "playwright-core";
import en from "../../../plugins/computer-use/locales/en.json";
import ru from "../../../plugins/computer-use/locales/ru.json";
import storage from "../../../plugins/storage/locales/ru.json";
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

test.skipIf(!hasDesktop)(
  "only an explicit local gesture opens a prepared extension in the current group",
  () =>
    withPage(1280, async (page) => {
      const { main, button, pick } = ui(page, false);
      const opens = () =>
        page.evaluate(() =>
          JSON.parse(document.body.dataset.folderCalls ?? "[]"),
        );
      const open = button(ru.openFolder);
      await button(ru.tab).click();
      expect(await open.count()).toBe(0);
      await button(ru.export).click();
      await open.waitFor();
      await open.dispatchEvent("click");
      expect(await opens()).toEqual([]);
      await open.focus();
      await page.keyboard.press("Enter");
      await main.getByText(ru.openFailed).waitFor();
      const expected = {
        owner: "mac",
        scope: "scope-mac",
        prepared: "c".repeat(32),
      };
      expect(await opens()).toEqual([expected]);
      await open.click();
      await main.getByText(ru.openFailed).waitFor({ state: "detached" });
      expect(await opens()).toEqual([expected, expected]);
      await change(page, "otherGroup");
      await open.waitFor({ state: "detached" });
      await button(ru.tab).click();
      expect(await open.count()).toBe(0);
      await pick(ru.computer, "lab");
      await button(ru.tab).click();
      await button(ru.export).click();
      await main
        .getByText(ru.locate.replace("{{computer}}", "MacBook Pro · lab"))
        .waitFor();
      expect(await main.innerText()).not.toContain(storage.open);
      expect(await open.count()).toBe(0);
      await change(page, "badFolder");
      await button(ru.export).click();
      await main.getByText(ru.failed).waitFor();
      expect(await main.innerText()).not.toContain("/invalid/");
      expect(await opens()).toEqual([expected, expected]);
    }),
  30000,
);

for (const width of [1280, 390]) {
  const touch = width < 600;
  test.skipIf(!touch && !hasDesktop)(
    `Computer Use at ${width}px keeps a large chat choice only in its original group`,
    () =>
      withPage(width, async (page) => {
        const { main, use } = ui(page, touch);
        const field = main.getByRole("combobox", {
          name: ru.chat,
          exact: true,
        });
        const list = page.getByRole("listbox");
        await change(page, "longChats");
        await use(field);
        await list.waitFor();
        expect(await list.getByRole("option").count()).toBeLessThan(80);
        await page.keyboard.press("End");
        await list.locator('[aria-posinset="2000"]:focus').waitFor();
        await page.keyboard.press("Enter");
        await list.waitFor({ state: "hidden" });
        expect(await field.innerText()).toBe("Chat 1999");

        await use(field);
        await list.waitFor();
        await page.keyboard.type("middle");
        const middle = list.locator('[aria-posinset="1001"]:focus');
        await middle.waitFor();
        expect(await middle.innerText()).toBe("Middle · chat-1000");
        expect(await list.locator('[aria-posinset="1002"]').innerText()).toBe(
          "Middle · chat-1001",
        );
        await use(middle);
        await list.waitFor({ state: "hidden" });
        await change(page, "ready");
        await main.getByText(ru.phase.ready).first().waitFor();
        expect(await field.innerText()).toBe("Middle · chat-1000");
        await use(field);
        await list.waitFor();
        await change(page, "otherGroup");
        await list.waitFor({ state: "hidden" });
        expect(await field.innerText()).not.toBe("Middle · chat-1000");
        expect(await calls(page)).toEqual([]);
      }),
    20000,
  );
}

for (const width of [1280, 390, 320]) {
  const touch = width < 600;
  test.skipIf(!touch && !hasDesktop)(
    `production Computer Use at ${width}px scopes setup and one-time decisions to the selected owner`,
    async () =>
      withPage(width, async (page) => {
        const { main, button, box, use, pick, fits } = ui(page, touch);
        await button(ru.install).waitFor();
        await main.getByText(ru.driverHint).waitFor();
        expect(await calls(page)).toEqual([]);
        await fits();
        await change(page, "unsupported");
        await main.getByText(ru.requirements).waitFor();
        expect(await button(ru.install).count()).toBe(0);
        await use(button(ru.tab));
        await main.getByText(ru.extensionHint).waitFor();
        await use(button(ru.window));
        await change(page, "missing");
        await button(ru.install).waitFor();
        expect(await calls(page)).toEqual([]);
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
        expect(await box(ru.tool.click).isChecked()).toBe(false);
        expect(await box(ru.tool.read).isChecked()).toBe(false);
        expect(await button(ru.connect).isDisabled()).toBe(true);
        await use(button(ru.tab));
        await use(button(ru.export));
        await main.getByText("computer-use/extension-0123456789ab").waitFor();
        expect(await button(ru.openFolder).count()).toBe(touch ? 0 : 1);
        if (touch) {
          await main
            .getByText(ru.locate.replace("{{computer}}", "MacBook Pro · mac"))
            .waitFor();
          expect(await main.innerText()).not.toContain(storage.open);
        }
        await fits();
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

  test.skipIf(!touch && !hasDesktop)(
    `chat at ${width}px keeps a reviewed action and all four controls in reach`,
    async () =>
      withPage(width, async (page) => {
        const { card, control, expectControlsVisible, use } =
          await openReviewedChat(page, touch);
        await change(page, "approval");
        await card.getByText(ru.action.click).waitFor();
        expect(await card.innerText()).toContain("Codex · Calculator");
        expect(await control(ru.allow).isEnabled()).toBe(true);
        await expectControlsVisible([
          ru.allow,
          ru.reject,
          ru.pause,
          ru.disconnect,
        ]);
        if (touch) {
          await use(control(ru.allow));
        } else {
          // A second node has a chat with the same local ID and title.
          await page.getByText("MacBook Pro · lab", { exact: true }).click();
          await card.waitFor({ state: "detached" });
          await page
            .getByText("MacBook Pro · mac", { exact: true })
            .first()
            .click();
          await card.getByText(ru.action.click).waitFor();
          await control(ru.allow).focus();
          await page.keyboard.press("Tab");
          expect(
            await control(ru.reject).evaluate(
              (b) => b === document.activeElement,
            ),
          ).toBe(true);
          await page.keyboard.press("Shift+Tab");
          await page.keyboard.press("Space");
        }
        await control(ru.allow).waitFor({ state: "detached" });
        // Long input must be readable in full without pushing the decision
        // controls under the composer or focusing the approval automatically.
        await change(page, "typing");
        const inspect = control(ru.inspect);
        await inspect.waitFor();
        expect(await control(ru.allow).count()).toBe(0);
        await expectControlsVisible([
          ru.inspect,
          ru.reject,
          ru.pause,
          ru.disconnect,
        ]);
        const dialog = page.getByRole("dialog", { name: ru.action.type });
        if (touch) await use(inspect);
        else {
          await inspect.focus();
          await page.keyboard.press("Enter");
        }
        await dialog.getByText("Note", { exact: true }).waitFor();
        expect(
          await dialog.getByText("abcdef", { exact: false }).textContent(),
        ).toBe("abcdef ".repeat(70));
        expect(
          await dialog.evaluate(
            (el) => el.scrollWidth <= el.clientWidth && el.scrollTop === 0,
          ),
        ).toBe(true);
        const deny = dialog.getByRole("button", {
          name: ru.reject,
          exact: true,
        });
        if (touch) await use(deny);
        else {
          await dialog.locator(":focus").waitFor();
          expect(await dialog.locator("button:focus").count()).toBe(0);
          await page.keyboard.press("Tab");
          expect(
            await deny.evaluate((el) => el === document.activeElement),
          ).toBe(true);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          expect(
            (await calls(page)).filter((r) => r.action === "decide"),
          ).toHaveLength(1);
          await use(control(ru.reject));
        }
        await inspect.waitFor({ state: "detached" });
        await use(control(ru.pause));
        await use(control(ru.resume));
        await use(control(ru.disconnect));
        await card.waitFor({ state: "detached" });
        const actions = (await calls(page)).filter((r) =>
          ["decide", "pause", "resume", "disconnect"].includes(r.action),
        );
        expect(actions.map((r) => r.action)).toEqual([
          "decide",
          "decide",
          "pause",
          "resume",
          "disconnect",
        ]);
        expect(
          actions.every(
            (r) => r.target === "mac" && r.payload.chatId === "sample",
          ),
        ).toBe(true);
        expect(actions[0].payload.allow).toBe(true);
        expect(actions[1].payload.allow).toBe(false);
      }),
    20000,
  );
}

async function openReviewedChat(page: Page, touch: boolean) {
  const { button, box, use, pick } = ui(page, touch);
  await change(page, "ready");
  await pick(ru.chat, copy.chat);
  await pick(ru.provider, "Codex");
  await use(button(ru.show));
  await pick(ru.chooseWindow, "Calculator");
  await use(box(ru.tool.read));
  await use(box(ru.tool.click));
  await use(box(ru.tool.type));
  await use(button(ru.connect));
  await use(button(ru.openChat));

  const card = page.getByRole("region", { name: ru.active });
  const control = (name: string) =>
    card.getByRole("button", { name, exact: true });
  async function expectControlsVisible(names: string[]) {
    for (const name of names) {
      const fits = await control(name).evaluate((b) => {
        const r = b.getBoundingClientRect();
        const x = r.x + r.width / 2;
        return (
          r.height >= 40 &&
          r.width >= 40 &&
          [r.top + 2, r.bottom - 2].every((y) =>
            b.contains(document.elementFromPoint(x, y)),
          )
        );
      });
      expect(fits).toBe(true);
    }
  }

  return { card, control, expectControlsVisible, use };
}
for (const [width, height] of [
  [320, 390],
  [320, 470],
  [390, 844],
]) {
  test(
    `a pending review and five agents leave one complete message visible at ${width}×${height}`,
    async () =>
      withPage(width, async (page) => {
        const { control } = await openReviewedChat(page, true);
        const panel = page.locator("[data-agent-panel]");
        const toggle = panel.locator("button[aria-expanded]").first();
        const input = page.locator("[data-chat-composer] textarea");
        const history = page.locator(".chat-history");
        const message = history.getByText("Current message", { exact: true });
        const draft = "First\nSecond\nThird\nFourth\nFifth";
        const visible = async () => {
          await page.waitForFunction(() => {
            const view = document.querySelector(".chat-viewport");
            return (
              view && view.scrollHeight - view.clientHeight - view.scrollTop < 1
            );
          });
          const box = await history.boundingBox();
          const row = await message.boundingBox();
          if (!box || !row) throw Error("Missing message");
          expect(row.y).toBeGreaterThanOrEqual(box.y);
          expect(row.y + row.height).toBeLessThanOrEqual(box.y + box.height);
          return box.height;
        };
        await change(page, "agents");
        await message.waitFor();
        if ((await toggle.getAttribute("aria-expanded")) !== "true")
          await toggle.tap();
        await panel.locator("ul").waitFor();
        await input.tap();
        await input.fill(draft);
        await page.setViewportSize({ width, height });
        await change(page, "typing");
        await control(ru.inspect).waitFor();
        const end =
          process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
        await input.press(end);
        await page.keyboard.insertText("!");
        expect(await input.inputValue()).toBe(`${draft}!`);
        const expanded = await history.evaluate((el) => el.clientHeight);
        if (width === 390) {
          expect(
            await panel.locator("ul").evaluate((list) => {
              const second = list.children[1].getBoundingClientRect();
              return second.bottom <= list.getBoundingClientRect().bottom;
            }),
          ).toBe(true);
          await panel.locator("li").last().scrollIntoViewIfNeeded();
          expect(
            await panel.locator("ul").evaluate((list) => list.scrollTop),
          ).toBeGreaterThan(0);
        }
        await toggle.tap();
        await panel.locator("ul").waitFor({ state: "hidden" });
        expect(
          await history.evaluate((el) => el.clientHeight),
        ).toBeGreaterThanOrEqual(expanded);
        await visible();
        await toggle.tap();
        await panel.locator("ul").waitFor();
        expect(await visible()).toBe(expanded);
        await input.tap();
        await input.press(end);
        await page.keyboard.insertText("?");
        expect(
          await input.evaluate((field: HTMLTextAreaElement) => {
            // A native caret can leave some of the line's lower leading off screen.
            const style = getComputedStyle(field);
            const line = Number.parseFloat(style.lineHeight);
            const leading = (line - Number.parseFloat(style.fontSize)) / 2;
            return (
              field === document.activeElement &&
              field.selectionEnd === field.value.length &&
              field.clientHeight >= line &&
              field.scrollHeight - field.scrollTop - field.clientHeight <=
                leading
            );
          }),
        ).toBe(true);
        await page.setViewportSize({ width, height: 844 });
        expect(await input.inputValue()).toBe(`${draft}!?`);
      }),
    20000,
  );
}

for (const height of [390, 470]) {
  test(
    `the 320×${height} keyboard viewport keeps decisions and the full input available`,
    async () =>
      withPage(320, async (page) => {
        const { card, control, expectControlsVisible } = await openReviewedChat(
          page,
          true,
        );
        const input = page.locator("[data-chat-composer] textarea");
        const draft = Array.from(
          { length: 5 },
          (_, i) => `Unsent draft ${i}`,
        ).join("\n");
        await page
          .locator("li[aria-setsize]")
          .last()
          .waitFor({ state: "attached" });
        await input.tap();
        await input.fill(draft);
        await page.setViewportSize({ width: 320, height });
        await change(page, "typing");
        const inspect = control(ru.inspect);
        await inspect.waitFor();
        expect(
          await card.boundingBox().then((box) => box?.height),
        ).toBeLessThanOrEqual(56);
        await expectControlsVisible([
          ru.inspect,
          ru.reject,
          ru.pause,
          ru.disconnect,
        ]);
        expect(await control(ru.allow).count()).toBe(0);
        await inspect.tap();
        const dialog = page.getByRole("dialog", { name: ru.action.type });
        await dialog.getByText("Note", { exact: true }).waitFor();
        expect(
          await dialog.getByText("abcdef", { exact: false }).textContent(),
        ).toBe("abcdef ".repeat(70));
        expect(
          await dialog.evaluate(
            (el) => el.scrollWidth <= el.clientWidth && el.scrollTop === 0,
          ),
        ).toBe(true);
        const deny = dialog.getByRole("button", {
          name: ru.reject,
          exact: true,
        });
        await deny.scrollIntoViewIfNeeded();
        expect(await dialog.evaluate((el) => el.scrollTop > 0)).toBe(true);

        // A replacement ticket must close the old review, even with the same window and session.
        await change(page, "approval");
        await dialog.waitFor({ state: "detached" });
        expect(await page.getByText("abcdef", { exact: false }).count()).toBe(
          0,
        );
        await control(ru.inspect).tap();
        const replacement = page.getByRole("dialog", { name: ru.action.click });
        await replacement.getByText("7", { exact: true }).waitFor();
        // Hiding the keyboard cannot turn review into inline approval.
        await page.setViewportSize({ width: 320, height: 640 });
        await replacement
          .getByRole("button", { name: ru.reject, exact: true })
          .tap();
        await replacement.waitFor({ state: "detached" });
        expect(
          (await calls(page))
            .filter((r) => r.action === "decide")
            .map((r) => [r.payload.ticket, r.payload.allow]),
        ).toEqual([["one", false]]);
        expect(await input.inputValue()).toBe(draft);
      }),
    20000,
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
  "mobile approval requires a complete review and shows the full input after the field name",
  async () =>
    withPage(320, async (page) => {
      const { main, button, box, use, pick, fits } = ui(page, true);
      await change(page, "ready");
      await pick(ru.chat, copy.chat);
      await pick(ru.provider, "Codex");
      await use(button(ru.show));
      await pick(ru.chooseWindow, "Calculator");
      await use(box(ru.tool.read));
      await use(box(ru.tool.type));
      await use(button(ru.connect));

      await change(page, "incomplete");
      await main.getByText(ru.reviewFailed).waitFor();
      expect(await button(ru.allow).isDisabled()).toBe(true);
      await use(button(ru.reject));
      await button(ru.reject).waitFor({ state: "detached" });

      await change(page, "typing");
      await main.getByText(ru.inputText).waitFor();
      await main.getByText("Note", { exact: true }).waitFor();
      const text = main.locator("bdi").filter({ hasText: "abcdef" });
      expect(await text.textContent()).toBe("abcdef ".repeat(70));
      expect(
        await text.evaluate(
          (el) =>
            el.clientHeight >= el.scrollHeight - 1 &&
            el.clientWidth >= el.scrollWidth - 1,
        ),
      ).toBe(true);
      await fits();
      expect(await button(ru.allow).isEnabled()).toBe(true);
      await use(button(ru.reject));
      expect(
        (await calls(page))
          .filter((r) => r.action === "decide")
          .map((r) => r.payload.allow),
      ).toEqual([false, false]);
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
        expect(await button(en.install).isDisabled()).toBe(true);
        await use(button(en.refresh));
        await main.getByRole("progressbar").waitFor();
        expect(await button(en.install).count()).toBe(0);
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

const waiting = (page: Page, count: number) =>
  page.waitForFunction((n) => document.body.dataset.held === String(n), count);

for (const width of [1280, 390]) {
  const touch = width < 600;

  test.skipIf(!touch && !hasDesktop)(
    `manual Computer Use checks at ${width}px respect newer owner snapshots in settings and chat`,
    async () =>
      withPage(width, async (page) => {
        const { main, button, use } = ui(page, touch);
        const verify = async (
          control: (name: string) => Locator,
          action: string,
          result: Locator,
        ) => {
          for (const delayed of [false, true]) {
            for (let i = 0; i < 12; i++) await change(page, "background");
            await change(page, "unknown");
            await use(control(action));
            await control(ru.refresh).waitFor();
            if (delayed) await change(page, "hold-status");
            await use(control(ru.refresh));
            if (delayed) await waiting(page, 1);
            else await result.waitFor();
            await change(page, "background");
            if (delayed) {
              await change(page, "release");
              await waiting(page, 0);
            }
            await control(action).waitFor();
            expect(await result.count()).toBe(0);
            if (delayed) {
              await use(control(ru.refresh));
              await control(ru.refresh).waitFor({ state: "detached" });
            }
          }
        };
        await verify(button, ru.install, main.getByRole("progressbar"));
        const { card, control } = await openReviewedChat(page, touch);
        await card.getByText("Calculator · Standard (#42)").waitFor();
        await verify(control, ru.pause, control(ru.resume));
        expect(
          (await calls(page))
            .map((r) => r.action)
            .filter((action) =>
              ["install", "status", "pause"].includes(action),
            ),
        ).toEqual([
          "install",
          "status",
          "install",
          "status",
          "status",
          "pause",
          "status",
          "pause",
          "status",
          "status",
        ]);
      }),
    20000,
  );

  test.skipIf(!touch && !hasDesktop)(
    `a Computer Use action at ${width}px checks the latest owner and ticket before React commits`,
    async () =>
      withPage(width, async (page) => {
        const { control } = await openReviewedChat(page, touch);
        const allow = page.getByRole("button", {
          name: ru.allow,
          exact: true,
          disabled: false,
        });
        const activate = async (changeTo: string) => {
          await change(page, "approval");
          await allow.evaluate((button, detail) => {
            window.dispatchEvent(new CustomEvent("fixture-state", { detail }));
            (button as HTMLButtonElement).click();
          }, changeTo);
          return (await calls(page)).filter((row) => row.action === "decide");
        };
        // Background usage leaves the review valid. A different ticket or
        // device group invalidates it even when the owner ID is unchanged.
        expect(await activate("background")).toHaveLength(1);
        await control(ru.reject).waitFor({ state: "detached" });
        expect(await activate("typing")).toHaveLength(1);
        await control(ru.inspect).waitFor();
        expect(await activate("otherGroup")).toHaveLength(1);
      }),
    20000,
  );

  test.skipIf(!touch && !hasDesktop)(
    `coalesced Computer Use reconnects at ${width}px retire inline and dialog approvals`,
    async () =>
      withPage(width, async (page) => {
        const { control, use } = await openReviewedChat(page, touch);
        const enabled = page.getByRole("button", {
          name: ru.allow,
          exact: true,
          disabled: false,
        });
        const reconnect = async () => {
          await page.evaluate(() => {
            for (const detail of ["hold-review", "offline", "online"])
              window.dispatchEvent(
                new CustomEvent("fixture-state", { detail }),
              );
          });
          await page.evaluate(
            () =>
              new Promise<void>((done) => requestAnimationFrame(() => done())),
          );
          expect(await enabled.count()).toBe(0);
        };
        for (const request of ["approval", "typing"]) {
          await change(page, request);
          if (request === "typing") await use(control(ru.inspect));
          await enabled.focus();
          await reconnect();
          await waiting(page, 1);
          await reconnect();
          await waiting(page, 2);
          await change(page, "release");
          await waiting(page, 1);
          expect(await enabled.count()).toBe(0);
          expect(await control(ru.reject).isEnabled()).toBe(true);
          await change(page, "release");
          if (request === "typing") await use(control(ru.inspect));
          await use(enabled);
          await control(ru.reject).waitFor({ state: "detached" });
        }
        expect(
          (await calls(page))
            .filter((row) => row.action === "decide")
            .map((row) => row.payload.proof),
        ).toEqual(["user-reviewed-new-new", "user-reviewed-new-new-new-new"]);
      }),
    20000,
  );

  test.skipIf(!touch && !hasDesktop)(
    `a Computer Use reconnect at ${width}px retires open reviews and delayed proofs for the same ticket`,
    async () =>
      withPage(width, async (page) => {
        const { card, control, use } = await openReviewedChat(page, touch);
        await change(page, "typing");
        const dialog = page.getByRole("dialog", { name: ru.action.type });
        const allow = dialog.getByRole("button", { name: ru.allow });
        const enabled = page.getByRole("button", {
          name: ru.allow,
          exact: true,
          disabled: false,
        });
        await use(control(ru.inspect));
        await allow.focus();
        const offline = async () => {
          await change(page, "offline");
          await page
            .locator(`section[aria-label="${ru.active}"]`)
            .getByText(ru.offline, { exact: false })
            .waitFor({ state: "attached" });
          expect(await enabled.count()).toBe(0);
        };
        const online = async (count: number) => {
          await change(page, "hold-review");
          await change(page, "online");
          await waiting(page, count);
          expect(await enabled.count()).toBe(0);
          expect(await control(ru.reject).isEnabled()).toBe(true);
          expect(await control(ru.disconnect).isEnabled()).toBe(true);
        };
        await offline();
        await online(1);
        await offline();
        await online(2);
        await change(page, "release");
        await waiting(page, 1);
        expect(await enabled.count()).toBe(0);
        expect(
          (await calls(page)).filter((r) => r.action === "decide"),
        ).toEqual([]);
        await change(page, "release");
        await use(control(ru.inspect));
        await use(allow);
        await dialog.waitFor({ state: "detached" });
        const decisions = () =>
          calls(page).then((entries) =>
            entries.filter((row) => row.action === "decide"),
          );
        expect((await decisions()).map((row) => row.payload.proof)).toEqual([
          "user-reviewed-new-new",
        ]);

        await change(page, "approval");
        await control(ru.allow).and(page.locator(":enabled")).waitFor();
        await change(page, "unknown");
        await use(control(ru.allow));
        await card.getByText(ru.unknown).waitFor();
        await offline();
        await online(1);
        await change(page, "release");
        await card.getByText("7", { exact: true }).waitFor();
        expect(await control(ru.allow).isDisabled()).toBe(true);
        await change(page, "timeout");
        await use(control(ru.refresh));
        await card.getByText("7", { exact: true }).waitFor();
        await control(ru.refresh).and(page.locator(":enabled")).waitFor();
        expect(await control(ru.allow).isDisabled()).toBe(true);
        await use(control(ru.reject));
        await use(control(ru.disconnect));
        await card.waitFor({ state: "detached" });
        expect((await decisions()).map((row) => row.payload.allow)).toEqual([
          true,
          true,
          false,
        ]);
      }),
    20000,
  );

  test.skipIf(!touch && !hasDesktop)(
    `settings retain the Computer Use retry guard after reconnect at ${width}px`,
    async () =>
      withPage(width, async (page) => {
        const { main, button, use } = ui(page, touch);
        const enabled = (name: string) =>
          button(name).and(page.locator(":enabled"));
        await change(page, "hold-install");
        await change(page, "unknown");
        await use(button(ru.install));
        await waiting(page, 1);
        await change(page, "offline");
        await main
          .getByText(ru.offlineHint.split("{{")[0], { exact: false })
          .waitFor();
        await change(page, "release");
        await waiting(page, 0);
        await change(page, "online");
        await main.getByText(ru.unknown).waitFor();
        expect(await button(ru.install).isDisabled()).toBe(true);
        for (const reason of ["timeout", "unavailable"]) {
          await change(page, reason);
          await use(button(ru.refresh));
          await enabled(ru.refresh).waitFor();
          expect(await button(ru.install).isDisabled()).toBe(true);
        }

        await change(page, "otherGroup");
        await enabled(ru.install).waitFor();
        await change(page, "unknown");
        await use(button(ru.install));
        await change(page, "hold-status");
        await use(button(ru.refresh));
        await waiting(page, 1);
        await change(page, "firstGroup");
        await enabled(ru.refresh).waitFor();
        await change(page, "release");
        await waiting(page, 0);
        expect(await main.getByRole("progressbar").count()).toBe(0);
        expect(await button(ru.install).isDisabled()).toBe(true);
        await use(button(ru.refresh));
        await enabled(ru.install).waitFor();
        expect((await calls(page)).map((row) => row.action)).toEqual([
          "install",
          "status",
          "status",
          "install",
          "status",
          "status",
        ]);
      }),
    15000,
  );
}
