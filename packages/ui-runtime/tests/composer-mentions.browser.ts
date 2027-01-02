import { expect, test } from "bun:test";
import { join } from "node:path";
import { cluster, eventually } from "../../../apps/core/tests/cluster";
import { newProfile, start } from "../../../apps/core/tests/harness";
import {
  answer,
  astra,
  checking,
  coordinator,
  followup,
  mentionCatalog,
  prompt,
  single,
} from "../../../apps/core/tests/mention-fixture";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test.skipIf(process.platform === "win32")(
  "composer resolves short catalog names and hands a second step to a paired computer",
  async () => {
    const { home, browser, connect, errors } = await desktopHarness(
      process.env.INF_WEBKIT ? "webkit" : "chrome",
    );
    const page = browser.pages()[0];
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    const chip = page.locator("[data-inline-mention]");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const shot = async (name: string) => {
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, name + ".png"),
          animations: "disabled",
        });
    };
    if (process.env.INF_UI_EVIDENCE) console.info(home);
    try {
      await cluster(
        async (desk, mac) => {
          await desk.call("network.rename", {
            deviceId: "laptop",
            name: "Macbook",
          });
          await desk.conversation("setDefaultProvider", {
            providerId: coordinator,
            expectedRevision: 0,
          });
          const { chat } = await desk.open("Weather request");
          await page.emulateMedia({
            reducedMotion: "reduce",
            colorScheme: "dark",
          });
          await page.addInitScript(() => {
            Object.defineProperty(navigator, "clipboard", {
              value: {
                writeText: async (value: string) => {
                  document.documentElement.dataset.copied = value;
                },
              },
            });
          });
          let emptyCatalog = false;
          await connect(page, (method, params) => {
            const call = params as { method?: string };
            if (
              emptyCatalog &&
              method === "plugin.call" &&
              (call.method === "check" || call.method === "catalog")
            )
              return Promise.resolve({ models: [] });
            return desk.call(method, params);
          });
          await editor.fill("@ast");
          await page
            .getByText("GPT-6.3-Astra", { exact: true })
            .first()
            .waitFor();
          await shot("search");
          await editor.press("Tab");
          await expect.poll(() => chip.count()).toBe(1);
          expect(await editor.inputValue()).toBe("@Astra ");
          await editor.press("Backspace");
          expect(await editor.inputValue()).toBe("");
          await editor.press("Control+z");
          await expect.poll(() => chip.count()).toBe(1);
          await editor.fill(prompt + " на @Macbook");
          await editor.press("Escape");
          await expect.poll(() => chip.count()).toBe(3);
          await shot("mentions");
          if (process.env.INF_UI_EVIDENCE)
            await page
              .getByRole("form", { name: "Message composer" })
              .screenshot({
                path: join(home, "field.png"),
                animations: "disabled",
              });
          await page.setViewportSize({ width: 390, height: 844 });
          await shot("phone");
          await button("Send message").click();
          await page
            .locator("[data-answer]")
            .getByText(answer, { exact: true })
            .first()
            .waitFor({ timeout: 15000 });
          expect(
            (await desk.conversation("history", { chatId: chat.id })).at(-1)
              .text,
          ).toBe(answer);
          expect((await mac.call("state.snapshot")).chats[0].title).toBe(
            "Summary",
          );
          await expect
            .poll(() => page.locator("[data-agent-report]").count())
            .toBe(2);
          await shot("result");
          expect(
            await page
              .locator('[data-from="user"] [data-chat-mention]')
              .count(),
          ).toBe(3);
          expect(
            await page.locator("[data-answer] [data-chat-mention]").count(),
          ).toBe(2);
          await button("Open subchat · Summary").click();
          await page
            .getByRole("heading", { name: "Summary", exact: true })
            .waitFor();
          await page.setViewportSize({ width: 1200, height: 800 });
          await page
            .getByRole("button", { name: /^Back to parent chat/ })
            .click();
          await page
            .getByRole("heading", { name: "Weather request", exact: true })
            .waitFor();
          await button("Subchats").click();
          await button("Summary · Macbook").waitFor();
          await shot("subchats");
          await page.keyboard.press("Escape");
          await editor.fill("Show agent names");
          await button("Send message").click();
          await page
            .getByText("inf_control / start", { exact: true })
            .first()
            .waitFor();
          const last = page.locator("[data-reply]").last();
          await expect
            .poll(() => last.locator("[data-chat-mention]").count())
            .toBe(4);
          expect(await last.locator("code").innerText()).toBe("@Neon");
          expect(
            await last.locator("[data-chat-mention]").allTextContents(),
          ).toEqual(["@Neon", "@Luna", "@Neon", "@Luna"]);
          const handles = await last
            .locator("[data-chat-mention]")
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const range = document.createRange();
                range.selectNodeContents(node);
                const selection = getSelection();
                selection?.removeAllRanges();
                selection?.addRange(range);
                const text = selection?.toString();
                selection?.removeAllRanges();
                return text;
              }),
            );
          expect(handles).toEqual(["@Neon", "@Luna", "@Neon", "@Luna"]);
          await last
            .getByRole("button", { name: "Copy message", exact: true })
            .click();
          expect(
            await page.locator("html").getAttribute("data-copied"),
          ).toContain("@Neon сбор данных, затем **@Luna**");
          await shot("answer");
          if (process.env.INF_UI_EVIDENCE) {
            const tags = last.locator("[data-chat-mention]");
            const box = await last.boundingBox();
            const first = await tags.first().boundingBox();
            const end = await tags.last().boundingBox();
            if (box && first && end)
              await page.screenshot({
                path: join(home, "agent-tags.png"),
                animations: "disabled",
                clip: {
                  x: box.x - 16,
                  y: first.y - 14,
                  width: Math.min(box.width + 32, 620),
                  height: end.y + end.height - first.y + 28,
                },
              });
          }
          emptyCatalog = true;
          await page.setViewportSize({ width: 1200, height: 1300 });
          await page.reload();
          await page
            .getByText("Weather request", { exact: true })
            .last()
            .click();
          await page
            .getByRole("heading", { name: "Weather request", exact: true })
            .waitFor();
          await expect
            .poll(() =>
              page.locator('[data-from="user"] [data-chat-mention]').count(),
            )
            .toBe(3);
          await expect
            .poll(() => page.locator("[data-agent-report]").count())
            .toBe(2);
          await expect
            .poll(() =>
              page
                .locator("[data-reply]")
                .last()
                .locator("[data-chat-mention]")
                .allTextContents(),
            )
            .toEqual(["@Neon", "@Neon"]);
          expect(errors).toEqual([]);
        },
        await mentionCatalog(),
      );
    } catch (error) {
      await shot("error");
      console.error(
        (await page.locator("body").innerText()).slice(-900),
        errors,
      );
      throw error;
    } finally {
      await browser.close();
    }
  },
  60000,
);

test.skipIf(process.platform === "win32")(
  "the mobile composer keeps the host selected while delegating to a second computer",
  async () => {
    const { home, browser, page, errors, connect } = await mobileHarness();
    if (process.env.INF_UI_EVIDENCE) console.info(home);
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    const shot = async (name: string) => {
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, name + ".png"),
          animations: "disabled",
        });
    };
    try {
      await cluster(
        async (desk, mac) => {
          await desk.call("network.rename", {
            deviceId: "laptop",
            name: "MacBook Air",
          });
          await desk.conversation("setDefaultProvider", {
            providerId: coordinator,
            expectedRevision: 0,
          });
          const { chat } = await desk.open("Mobile request");
          await page.setViewportSize({ width: 375, height: 812 });
          await page.emulateMedia({
            reducedMotion: "reduce",
            colorScheme: "light",
          });
          await connect(async (method, params) => {
            if (method === "network.list")
              return {
                deviceId: "phone",
                mobile: true,
                networkId: "",
                nodeId: "",
                configured: true,
                owner: false,
                peers: [
                  { deviceId: "desk", role: "node", online: true, owner: true },
                  { deviceId: "laptop", role: "node", online: true },
                ],
              };
            if (method !== "network.call") throw Error(method);
            const request = params as {
              peer: string;
              method: string;
              params: object;
            };
            return (request.peer === "desk" ? desk : mac).call(
              request.method,
              request.params,
            );
          });
          await editor.fill(prompt + " на @Mac");
          await page.getByText("MacBook Air", { exact: true }).first().tap();
          await expect
            .poll(() => page.locator("[data-inline-mention]").count())
            .toBe(3);
          await shot("mobile-composer");
          await page
            .getByRole("button", { name: "Send message", exact: true })
            .tap();
          await page
            .locator("[data-answer]")
            .getByText(answer, { exact: true })
            .waitFor({ timeout: 15000 });
          expect(
            (await desk.conversation("history", { chatId: chat.id })).at(-1)
              .text,
          ).toBe(answer);
          await expect
            .poll(() => page.locator("[data-agent-report]").count())
            .toBe(2);
          await shot("mobile-response");
          await page
            .getByRole("button", { name: "Open subchat · Summary" })
            .tap();
          await page
            .getByRole("heading", { name: "Summary", exact: true })
            .waitFor();
          await page.getByRole("button", { name: "More chat actions" }).tap();
          await page
            .getByRole("button", { name: "Subchats", exact: true })
            .tap();
          await page
            .getByRole("button", { name: /^Back to parent chat/ })
            .tap();
          await page
            .getByRole("heading", { name: "Mobile request", exact: true })
            .waitFor();
          expect(errors).toEqual([]);
        },
        await mentionCatalog(),
      );
    } catch (e) {
      await shot("error");
      console.error(
        (await page.locator("body").innerText()).slice(-800),
        errors,
      );
      throw e;
    } finally {
      await browser.close();
    }
  },
  60000,
);

test("the full name stays a badge before a question mark in a follow-up and receives the original answer", async () => {
  const { home, browser, connect, errors } = await desktopHarness(
    process.env.INF_WEBKIT ? "webkit" : "chrome",
  );
  const page = browser.pages()[0];
  const core = start(newProfile(), await mentionCatalog());
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  const send = async (text: string) => {
    await editor.fill(text);
    await page.locator("[data-inline-mention]").waitFor();
    await expect
      .poll(() =>
        page
          .getByRole("button", { name: "Send message", exact: true })
          .isEnabled(),
      )
      .toBe(true);
    await editor.press("Enter");
    await expect.poll(() => editor.inputValue()).toBe("");
  };
  if (process.env.INF_UI_EVIDENCE) console.info(home);
  try {
    await core.conversation("setDefaultProvider", {
      providerId: astra,
      expectedRevision: 0,
    });
    const { chat } = await core.open("Погода в Туле");
    await core.conversation("setProvider", {
      chatId: chat.id,
      providerId: astra,
      model: "gpt-6.3-astra",
      expectedRevision: 0,
    });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, core.call);
    await send(single);
    await eventually(
      async () =>
        (await core.call("state.snapshot")).turns[1]?.status ===
        "waiting_for_input",
    );
    const worker = (await core.call("state.snapshot")).turns[1];
    await send(followup);
    const prompts = page.locator('[data-from="user"] [data-chat-mention]');
    const responses = page.locator("[data-answer] [data-chat-mention]");
    await expect.poll(() => prompts.count()).toBe(2);
    await expect.poll(() => responses.count()).toBe(2);
    expect(await prompts.allTextContents()).toEqual([
      "@GPT-6.3-Astra",
      "@GPT-6.3-Astra",
    ]);
    expect(
      await page
        .locator('[data-slot="message-bubble-content"]')
        .last()
        .textContent(),
    ).toBe(followup);
    expect(await page.locator("[data-answer]").last().textContent()).toBe(
      checking,
    );
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, "question.png"),
        animations: "disabled",
      });
    await core.call("turns.respond", {
      turnId: worker.id,
      interactionId: worker.interactionId,
      answer: "Yes",
    });
    await page
      .locator("[data-answer]")
      .getByText(answer, { exact: true })
      .waitFor({ timeout: 15000 });
    await expect
      .poll(() => page.locator("[data-agent-report]").count())
      .toBe(1);
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    if (process.env.INF_UI_EVIDENCE) {
      await page.screenshot({
        path: join(home, "returned.png"),
        animations: "disabled",
      });
      await page
        .locator('[data-slot="message-group"]')
        .first()
        .screenshot({
          path: join(home, "follow-up.png"),
          animations: "disabled",
        });
    }
    expect(errors).toEqual([]);
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-900), errors);
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({ path: join(home, "error.png") });
    throw e;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);
