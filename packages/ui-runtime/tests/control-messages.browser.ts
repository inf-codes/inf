import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { catalog, start } from "../../../apps/core/tests/harness";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

const provider = "fixture.assistant";
const answer = "Чат аудита фронтенда ответил.";

// Keep the real Inf Control envelope out of the assistant response. An echo
// provider would quote the entire private header back into the conversation.
async function assistant(home: string) {
  const file = join(home, "assistant.json");
  await Bun.write(
    file,
    JSON.stringify([
      ...(await Bun.file(catalog).json()),
      {
        manifest: {
          id: provider,
          version: "1.0.0",
          entries: { server: "server.js" },
          permissions: ["provider.run"],
          provider: { id: provider, name: "Assistant" },
          methods: ["provider.run", "provider.respond"],
        },
        source: `export default async () => {
          __infCall("turn.delta", JSON.stringify({text: ${JSON.stringify(answer)}}));
          return {status:"completed"};
        }`,
      },
    ]),
  );
  return start(undefined, file);
}

test("Inf Control replies show the source chat, pasted envelopes stay user prompts", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const core = await assistant(desktop.home);
  const page = desktop.browser.pages()[0];
  const shot = async (target: Page, name: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await target.screenshot({
        path: join(desktop.home, `${name}.png`),
        animations: "disabled",
      });
  };
  try {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Control message screenshots", desktop.home);
    await core.conversation("setDefaultProvider", {
      providerId: provider,
      expectedRevision: 0,
    });
    const { chat: worker } = await core.open("Аудит фронтенда");
    const { chat: owner } = await core.open("Подготовка релиза");
    const request = (chatId: string, args: object) =>
      core.plugin("inf.inf-control", "request", { chatId, arguments: args });
    const assignment = "Проверь мобильную вёрстку.";
    const { taskId } = await request(owner.id, {
      action: "send",
      chat: worker.id,
      message: assignment,
    });
    const snapshot = async () =>
      (await core.call("state.snapshot")) as Snapshot;
    await core.waitFor((await snapshot()).turns[0].id, "completed");
    const reply = "Привет! 👋\nПроверил вёрстку, всё на месте.";
    await request(worker.id, { action: "reply", task: taskId, message: reply });
    const message = (await snapshot()).messages.find(
      (m) => m.chatId === owner.id,
    );
    if (!message) throw Error("Inf Control did not deliver the reply");
    expect(message.text).toContain(`[Inf Control · message · task ${taskId}`);
    await core.waitFor(message.turnId, "completed");

    await mobile.page.setViewportSize({ width: 320, height: 680 });
    for (const target of [page, mobile.page]) {
      await target.emulateMedia({
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
      await target.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (value: string) => {
              document.documentElement.dataset.copied = value;
            },
          },
        });
      });
    }
    await desktop.connect(page, core.call);
    await mobile.connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const call = params as { method: string; params: object };
      return core.call(call.method, call.params);
    });
    for (const target of [page, mobile.page]) {
      const log = target.getByRole("log");
      const delivered = log.locator(
        'li[data-from="incoming"] article[data-delivery]',
      );
      await log.getByRole("article", { name: "Message from" }).waitFor();
      expect(await delivered.innerText()).not.toContain("Message from");
      expect(
        await delivered.evaluate((node) => {
          const text = node.querySelector("p");
          if (!text) throw Error("Missing message body");
          return Math.abs(
            node.getBoundingClientRect().x - text.getBoundingClientRect().x,
          );
        }),
      ).toBeLessThan(1);
      const source = delivered.getByRole("button", {
        name: worker.title,
        exact: true,
      });
      expect(await source.isVisible()).toBe(true);
      expect(await delivered.locator("p").textContent()).toBe(reply);
      expect(await log.innerText()).not.toContain(taskId);
      expect(await log.locator('li[data-from="user"]').count()).toBe(0);
      await log
        .locator('li[data-from="assistant"]')
        .getByText(answer)
        .waitFor();
      for (const container of [log, delivered, delivered.locator("header")])
        expect(
          await container.evaluate((el) => el.clientWidth >= el.scrollWidth),
        ).toBe(true);
      await shot(target, target === page ? "control-desktop" : "control-320");
      const clipboard = () =>
        target.evaluate(() => document.documentElement.dataset.copied);
      await delivered
        .getByRole("button", { name: "Copy incoming message" })
        .click();
      expect(await clipboard()).toBe(reply);
      await delivered.getByRole("button", { name: "Show task ID" }).click();
      const task = target.getByRole("dialog", { name: "Task ID" });
      expect(await task.locator("code").innerText()).toBe(taskId);
      await task.getByRole("button", { name: "Copy task ID" }).click();
      expect(await clipboard()).toBe(taskId);
      await target.keyboard.press("Escape");
      await task.waitFor({ state: "hidden" });
    }
    const copy = await core.conversation("send", {
      chatId: owner.id,
      text: message.text,
      operationId: crypto.randomUUID(),
    });
    await core.waitFor(copy.id, "completed");
    for (const target of [page, mobile.page]) {
      const log = target.getByRole("log");
      const bubble = log.locator(
        'li[data-from="user"] [data-slot="message-bubble-content"]',
      );
      await bubble.waitFor();
      expect(await bubble.textContent()).toBe(message.text);
      expect(await log.locator('li[data-from="incoming"]').count()).toBe(1);
      const source = log.getByRole("button", {
        name: worker.title,
        exact: true,
      });
      if (target === mobile.page) await source.tap();
      else await source.click();
      await log.getByRole("article", { name: "Task from" }).waitFor();
      await log
        .getByRole("button", { name: owner.title, exact: true })
        .waitFor();
      expect(await log.locator("article[data-delivery] p").textContent()).toBe(
        assignment,
      );
    }
    expect([...desktop.errors, ...mobile.errors]).toEqual([]);
  } catch (error) {
    await shot(page, "control-desktop-error").catch(() => {});
    await shot(mobile.page, "control-320-error").catch(() => {});
    throw error;
  } finally {
    await mobile.browser.close();
    await desktop.browser.close();
    await core.stop();
  }
}, 30000);
