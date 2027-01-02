import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import type { Snapshot } from "../src";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("subchats keep their own drafts, survive a lost reply and stay reachable through folds and filters", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  const selected = (title: string) =>
    page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  const read = (): Promise<Snapshot> => core.call("state.snapshot");
  const calls: string[] = [];
  try {
    await core.useEchoFixture();
    const { chat: parent } = await core.open("Mobile release");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, async (method, params) => {
      const req = params as {
        plugin: string;
        method: string;
        params: { operationId: string };
      };
      const result = await core.call(method, params);
      if (req.plugin === "inf.conversation" && req.method === "subchat") {
        calls.push(req.params.operationId);
        if (calls.length === 1) throw Error("Lost response");
      }
      return result;
    });
    await editor.fill("Keep parent notes");
    await button("Mobile release").click({ button: "right" });
    await page.getByRole("menuitem", { name: "New subchat" }).click();
    await page
      .getByText(/Lost response/)
      .first()
      .waitFor();
    await button("Mobile release").click({ button: "right" });
    await page.getByRole("menuitem", { name: "New subchat" }).click();
    await selected("New chat");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(calls[1]);
    const snapshot = await read();
    expect(snapshot.chats).toHaveLength(2);
    expect(snapshot.chats.find((c) => c.id !== parent.id)?.parentChatId).toBe(
      parent.id,
    );
    expect(snapshot.turns).toHaveLength(0);
    await expect.poll(() => editor.inputValue()).toBe("");
    await editor.fill("Test notification delivery");
    await button("Back to parent chat · Mobile release").click();
    await selected("Mobile release");
    await expect.poll(() => editor.inputValue()).toBe("Keep parent notes");

    await button("Subchats of Mobile release").click();
    await page.locator('[data-chat-depth="1"]').waitFor({ state: "hidden" });
    await button("Subchats").click();
    await page
      .locator('[data-slot="popover-content"]')
      .getByRole("button", { name: "New chat", exact: true })
      .click();
    await selected("New chat");
    await expect
      .poll(() => editor.inputValue())
      .toBe("Test notification delivery");
    await button("Send message").click();
    await selected("Test notification delivery");
    await button("Test notification delivery").waitFor();
    await button("Subchats").click();
    await button("New subchat").click();
    await selected("New chat");
    expect(
      await page
        .locator("[data-chat-depth]")
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("data-chat-depth")),
        ),
    ).toEqual(["0", "1", "2"]);
    await button("Back to parent chat · Test notification delivery").click();
    await selected("Test notification delivery");
    await button("Model and reasoning").getByText("Local echo").waitFor();
    await button("Subchats").click();
    await button("New subchat").waitFor();
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Subchats desktop", home);
      await page.screenshot({
        path: join(home, "subchats.png"),
        animations: "disabled",
      });
    }
    await page.keyboard.press("Escape");
    await button("Mobile release").click();
    await button("Subchats of Mobile release").click();
    await button("Test notification delivery").waitFor({ state: "hidden" });
    await page.keyboard.press("Control+k");
    const search = page.getByLabel("Search chats", { exact: true });
    await search.fill("delivery");
    await button("Mobile release").waitFor({ state: "hidden" });
    await page
      .locator('[data-chat-depth="0"]')
      .getByRole("button", { name: "Test notification delivery", exact: true })
      .waitFor();
    await search.press("Enter");
    await selected("Test notification delivery");
    await search.press("Escape");
    await page
      .locator('[data-chat-depth="1"]')
      .getByRole("button", { name: "Test notification delivery", exact: true })
      .waitFor();
    await button("Mobile release").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await button("Mobile release").waitFor({ state: "hidden" });
    await page
      .locator('[data-chat-depth="0"]')
      .getByRole("button", { name: "Test notification delivery", exact: true })
      .waitFor();
    expect((await read()).turns).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 35000);

test("touch header creates an empty chat on the selected computer and goes back", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const core = start();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const peers: string[] = [];
  try {
    await core.useEchoFixture();
    const { chat } = await core.open("Release plan");
    await page.setViewportSize({ width: 320, height: 680 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const request = params as {
        peer: string;
        method: string;
        params: { method: string };
      };
      if (request.params?.method === "subchat") peers.push(request.peer);
      return core.call(request.method, request.params);
    });
    const more = button("More chat actions");
    await more.tap();
    await button("Subchats").tap();
    await button("New subchat").tap();
    await page
      .getByRole("heading", { level: 1, name: "New chat", exact: true })
      .waitFor();
    await more.tap();
    await button("Subchats").tap();
    const back = button("Back to parent chat · Release plan");
    await back.waitFor();
    const state: Snapshot = await core.call("state.snapshot");
    expect(peers).toEqual(["desktop"]);
    expect(state.chats.find((c) => c.id !== chat.id)?.parentChatId).toBe(
      chat.id,
    );
    expect(state.turns).toEqual([]);
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Subchats phone", home);
      await page.screenshot({
        path: join(home, "subchats-phone.png"),
        animations: "disabled",
      });
    }
    expect(
      await more.evaluate((el) => {
        const header = el.closest("header");
        return (
          header &&
          header.scrollWidth <= header.clientWidth &&
          (header.querySelector("h1")?.clientWidth ?? 0) > 48 &&
          el.getBoundingClientRect().right <= innerWidth
        );
      }),
    ).toBe(true);
    await back.tap();
    await page
      .getByRole("heading", { level: 1, name: "Release plan", exact: true })
      .waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 25000);
