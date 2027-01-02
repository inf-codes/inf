import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import type { ChatSelectionActions, LocalViews, Snapshot } from "../src";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

// Register an independent view through the packaged host, like a plugin
// installed while the chat is already open.
async function addAction(page: Page) {
  await page.evaluate(() => {
    const { register, modules } = (
      window as unknown as {
        __INF_UI__: {
          register: LocalViews["register"];
          modules: { react: typeof import("react") };
        };
      }
    ).__INF_UI__;
    const slot = "chat.selection.actions/v1";
    register(
      {
        id: "studio.notes",
        version: "1.0.0",
        permissions: [],
        requires: { uiApi: "^1.0.0", slots: [slot] },
      },
      (ui) => {
        ui.slots.add<ChatSelectionActions>(slot, (selection) =>
          modules.react.createElement(
            "button",
            {
              type: "button",
              disabled: !selection.canCompose,
              "data-context": JSON.stringify(selection),
              onClick: () => {
                Object.assign(window, { oldInsert: selection.insertText });
                selection.insertText(`Note: ${selection.text}`);
              },
            },
            "Note",
          ),
        );
      },
    );
  });
}

test("selection actions use just the highlighted text, keep the draft and never send", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const log = page.getByRole("log", { name: "Messages" });
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  const toolbar = page.getByRole("group", { name: "Text selection" });
  const action = (name: string) =>
    toolbar.getByRole("button", { name, exact: true });
  const highlight = async () => {
    const text = log.locator("[data-answer] strong");
    await text.waitFor();
    const box = await text.boundingBox();
    if (!box) throw Error("Missing selectable answer");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, y, { steps: 6 });
    await page.mouse.up();
    await toolbar.waitFor();
  };
  const dismissed = () => toolbar.waitFor({ state: "hidden" });
  const checkDraft = async (value: string) => {
    await dismissed();
    await expect.poll(() => editor.inputValue()).toBe(value);
    await expect
      .poll(() => editor.evaluate((el) => el === document.activeElement))
      .toBe(true);
  };
  try {
    await core.useEchoFixture();
    const { chat } = await core.open("Review notes");
    const source = 'visualize  {"path":"/tmp/mandarins-at-midnight.html"}';
    const { id } = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      operationId: "highlight",
      text: `Between midnight and 2 am we ate **10 mandarins**.\n\n${source}`,
    });
    await core.waitFor(id, "completed");
    const state: Snapshot = await core.call("state.snapshot");
    const answer = state.messages.find((m) => m.role === "assistant");
    if (!answer) throw Error("Missing assistant message");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copied = text;
          },
        },
      });
    });
    let fileReads = 0;
    await connect(page, (method, params) => {
      const request = params as { plugin?: string; method?: string };
      if (request.plugin === "inf.inline-vis" && request.method === "preview")
        fileReads++;
      return core.call(method, params);
    });
    await editor.fill("$visualize");
    await page
      .getByRole("button", { name: /\$inf\.inline-vis:inline-vis/ })
      .click();
    expect(await editor.inputValue()).toBe("$inf.inline-vis:inline-vis ");
    await editor.fill("Keep this draft");
    const redraw = log.getByRole("button", { name: "Redraw in chat" });
    await redraw.waitFor();
    expect(await redraw.count()).toBe(1);
    expect(await editor.inputValue()).toBe("Keep this draft");

    // Dragging from empty space or the message header must not select the feed.
    const sidebar = page.getByRole("complementary", { name: "Chats" });
    const header = log.locator("[data-slot=message-header] span").first();
    const answerText = log.locator("[data-answer] strong");
    const collapsed = () =>
      page.evaluate(() => document.getSelection()?.isCollapsed);
    for (const origin of [sidebar, log, header]) {
      await origin.dragTo(answerText);
      expect(await collapsed()).toBe(true);
    }
    // WebKit dispatches selectstart on the text node even for user-select: none.
    expect(
      await header.evaluate((el) =>
        el.firstChild?.dispatchEvent(
          new Event("selectstart", { bubbles: true, cancelable: true }),
        ),
      ),
    ).toBe(false);

    await highlight();
    await log.click();
    await dismissed();
    expect(await collapsed()).toBe(true);

    await highlight();
    await page.keyboard.press("Tab");
    expect(
      await action("Quote").evaluate((el) => document.activeElement === el),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await dismissed();
    await highlight();
    await editor.click();
    await dismissed();

    // A range spanning two messages skips the header and has no single owner.
    await highlight();
    await log.locator("[data-slot=message-bubble-content]").dragTo(answerText);
    await dismissed();
    const across = await page.evaluate(() =>
      document.getSelection()?.toString(),
    );
    expect(across).toContain("mandarins-at-midnight.html");
    expect(across).toContain("Between midnight");
    expect(across).not.toContain(await header.innerText());
    expect(across).not.toContain(
      await log.locator("[data-slot=message-header] time").innerText(),
    );
    await page.evaluate(() => document.getSelection()?.removeAllRanges());

    await highlight();
    await action("Copy").click();
    await dismissed();
    expect(
      await page.evaluate(() => document.documentElement.dataset.copied),
    ).toBe("10 mandarins");
    expect(await editor.inputValue()).toBe("Keep this draft");
    await highlight();
    await action("Quote").click();
    const quoted = "Keep this draft\n\n> 10 mandarins";
    await checkDraft(quoted);

    await highlight();
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Selection evidence", home);
      await page.screenshot({
        path: join(home, "selection.png"),
        animations: "disabled",
      });
      const box = await toolbar.boundingBox();
      const row = await log.locator("li[data-from=assistant]").boundingBox();
      if (box && row)
        await page.screenshot({
          path: join(home, "selection-actions.png"),
          clip: {
            x: row.x - 20,
            y: box.y - 8,
            width: row.width + 40,
            height: row.y + row.height - box.y + 16,
          },
          animations: "disabled",
        });
    }
    await action("Visualize").click();
    const visual = `${quoted}\n\n$inf.inline-vis:inline-vis\n\n> 10 mandarins`;
    await checkDraft(visual);

    await addAction(page);
    await highlight();
    const note = action("Note");
    expect(
      JSON.parse((await note.getAttribute("data-context")) ?? "{}"),
    ).toMatchObject({
      text: "10 mandarins",
      quotation: "> 10 mandarins",
      chatId: chat.id,
      turnId: id,
      messageId: answer.id,
      role: "assistant",
      canCompose: true,
    });
    await note.click();
    const annotated = `${visual}\n\nNote: 10 mandarins`;
    await checkDraft(annotated);
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { oldInsert: ChatSelectionActions["insertText"] }
        ).oldInsert("late"),
      ),
    ).toBe(false);
    await highlight();
    await action("Reply").click();
    await checkDraft(`${annotated}\n\n> 10 mandarins\n\n`);

    await log.getByText("This chart uses another viewer").click();
    const reference = log.locator("details pre");
    expect(await reference.isVisible()).toBe(true);
    expect(await reference.textContent()).toBe(source);
    await editor.fill("Keep the chart title.");
    await redraw.click();
    await expect
      .poll(() => editor.inputValue())
      .toStartWith(
        "Keep the chart title.\n\n$inf.inline-vis:inline-vis\n\nRedraw",
      );
    expect(await editor.inputValue()).not.toContain("mandarins-at-midnight");
    expect(fileReads).toBe(0);

    const full = "x".repeat(4096);
    await editor.fill(full);
    await highlight();
    await action("Quote").click();
    await toolbar.getByRole("alert").waitFor();
    expect(await editor.inputValue()).toBe(full);
    await page.keyboard.press("Escape");
    await dismissed();
    expect((await core.call("state.snapshot")).turns).toHaveLength(1);
    expect(await core.conversation("queued", { chatId: chat.id })).toEqual([]);
    await core.conversation("update", {
      chatId: chat.id,
      expectedRevision: state.chats[0].revision,
      archived: true,
    });
    await page.reload();
    await page.getByText("Archived chat. Restore it to continue.").waitFor();
    await highlight();
    expect(await toolbar.getByRole("button").allTextContents()).toEqual([
      "Copy",
    ]);
    expect(await redraw.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 25000);

test("phone selection quotes multiple lines, works without Inline Vis and offers manual copy", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const core = start();
  try {
    await core.useEchoFixture();
    await core.call("plugins.enable", { id: "inf.inline-vis", enabled: false });
    const { chat } = await core.open("Quarterly report");
    const text = "Two lines of data\n$inf.inline-vis:inline-vis 42";
    const { id } = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      operationId: "mobile-highlight",
      text,
    });
    await core.waitFor(id, "completed");
    await page.setViewportSize({ width: 320, height: 680 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "clipboard", { value: undefined }),
    );
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const request = params as { method: string; params: object };
      return core.call(request.method, request.params);
    });
    const prompt = page
      .getByRole("log")
      .locator("[data-slot=message-bubble-content] > div")
      .first();
    const toolbar = page.getByRole("group", { name: "Text selection" });
    await prompt.selectText();
    await toolbar.waitFor();
    expect(await toolbar.getByRole("button").allTextContents()).toEqual([
      "Quote",
      "Reply",
      "Copy",
    ]);
    expect(
      await toolbar.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth
        );
      }),
    ).toBe(true);
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Mobile selection evidence", home);
      await page.screenshot({
        path: join(home, "selection-mobile.png"),
        animations: "disabled",
      });
    }
    await toolbar.getByRole("button", { name: "Copy" }).tap();
    const manual = page.getByRole("textbox", { name: "Text to copy" });
    expect(await manual.inputValue()).toBe(text);
    await page.keyboard.press("Escape");
    await manual.waitFor({ state: "hidden" });
    await prompt.selectText();
    await toolbar.getByRole("button", { name: "Reply" }).tap();
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await expect
      .poll(() => draft.inputValue())
      .toBe("> Two lines of data\n> \\$inf.inline-vis:inline-vis 42\n\n");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 25000);
