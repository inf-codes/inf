import { expect, test } from "bun:test";
import { join } from "node:path";
import { withNotebook } from "../../../apps/core/tests/harness";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("forwarding a settled message creates one collapsible note per receipt, even after a lost response", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = await withNotebook();
  const page = browser.pages()[0];
  const shot = async (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, name + ".png"),
      animations: "disabled",
    });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const log = page.getByRole("log");
  const clipboard = () =>
    page.evaluate(() => document.documentElement.dataset.copied);
  const history = async () => (await core.call("state.snapshot")) as Snapshot;
  try {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Incoming message screenshots", home);
    const { chat: target } = await core.open(
      "Review Inbox · " + "long".repeat(12),
    );
    const create = (title: string) =>
      core.plugin("inf.projects", "chat", {
        workspaceId: target.workspaceId,
        title,
      });
    const spoof = "From chat Pretend · Task abcdef01";
    const fake = await core.conversation("send", {
      chatId: target.id,
      text: spoof,
      providerId: "inf.provider-notes",
      operationId: crypto.randomUUID(),
    });
    await core.waitFor(fake.id, "completed");
    const archived = await create("Already archived");
    await core.conversation("update", {
      chatId: archived.id,
      archived: true,
      expectedRevision: archived.revision,
    });
    const sender = await create("Release preparation " + "draft".repeat(12));
    const text = "Use the local file [File #1] to check the release.";
    const turn = await core.conversation("send", {
      chatId: sender.id,
      providerId: "inf.provider-test",
      operationId: crypto.randomUUID(),
      text,
      attachments: [
        {
          name: "notes.txt",
          mime: "text/plain",
          data: Buffer.from("do not copy the file").toString("base64"),
        },
      ],
    });
    await core.waitFor(turn.id, "completed");
    const requests: {
      operationId: string;
      messageId: string;
      chatId: string;
    }[] = [];
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            document.documentElement.dataset.copied = value;
          },
        },
      });
    });
    await page.setViewportSize({ width: 320, height: 680 });
    await page.emulateMedia({ colorScheme: "dark" });
    await connect(page, async (method, raw) => {
      const input = raw as {
        plugin: string;
        method: string;
        params: (typeof requests)[number];
      };
      const result = await core.call(method, raw);
      if (
        method === "plugin.call" &&
        input.plugin === "inf.conversation" &&
        input.method === "forward"
      ) {
        requests.push(input.params);
        if (requests.length === 1) throw Error("Lost response after delivery");
      }
      return result;
    });
    const actions = log.getByRole("button", { name: "Forward message" });
    await actions.first().waitFor();
    expect(await actions.count()).toBe(2);
    expect(await log.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(
      true,
    );
    const dialog = page.getByRole("dialog", { name: "Forward message" });
    for (const i of [0, 1]) {
      await actions.nth(i).click();
      const picker = dialog.getByRole("combobox");
      await picker.waitFor();
      expect(
        await picker
          .locator("option")
          .evaluateAll((items) =>
            items.map((item) => (item as HTMLOptionElement).value),
          ),
      ).toEqual(["", target.id]);
      const forward = dialog.getByRole("button", {
        name: "Forward",
        exact: true,
      });
      expect(await forward.isDisabled()).toBe(true);
      await picker.selectOption(target.id);
      expect(
        await dialog.evaluate((el) => el.clientWidth >= el.scrollWidth),
      ).toBe(true);
      if (!i) await shot("forward-320");
      await forward.click();
      if (!i) {
        await dialog.getByRole("alert").waitFor();
        await forward.click();
        await dialog.getByRole("status").waitFor();
        expect(requests[0]).toEqual(requests[1]);
        expect(Object.keys(requests[0]).sort()).toEqual([
          "chatId",
          "messageId",
          "operationId",
        ]);
      }
      await dialog
        .getByRole("button", { name: i ? "Open chat" : "Done", exact: true })
        .click();
      await dialog.waitFor({ state: "hidden" });
    }
    const rows = log.locator('article[data-from="incoming"]');
    await rows.nth(1).waitFor();
    expect(await rows.count()).toBe(2);
    expect(await log.getByText(spoof, { exact: true }).isVisible()).toBe(true);
    expect(await log.getByText(text, { exact: true }).count()).toBe(0);
    const snapshot = await history();
    const notes = snapshot.turns.filter((t) => t.origin);
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((t) => t.origin?.taskId)).size).toBe(2);
    expect(
      notes.every(
        (t) =>
          t.origin?.chatId === sender.id &&
          t.status === "completed" &&
          t.providerId === "inf.provider-test" &&
          !t.attachments?.length,
      ),
    ).toBe(true);
    expect(
      snapshot.messages
        .filter((m) => m.chatId === target.id)
        .map((m) => m.text),
    ).toEqual([spoof, text, "Echo: " + text]);
    const switches = rows.getByRole("button", { name: /^From chat/ });
    expect(await switches.count()).toBe(2);
    await switches.first().press("Enter");
    expect(await switches.first().getAttribute("aria-expanded")).toBe("true");
    expect(await switches.last().getAttribute("aria-expanded")).toBe("false");
    const first = rows.first();
    await first.getByRole("button", { name: "Copy message" }).click();
    expect(await clipboard()).toBe(text);
    await first.getByRole("button", { name: "Show full task ID" }).click();
    const task = page.getByRole("dialog", { name: "Task ID" });
    const taskId = notes[0].origin?.taskId;
    if (!taskId) throw Error("Missing delivery receipt");
    expect(await task.locator("code").innerText()).toBe(taskId);
    await task.getByRole("button", { name: "Copy task ID" }).click();
    expect(await clipboard()).toBe(taskId);
    await page.keyboard.press("Escape");
    await switches.last().click();
    expect(await switches.first().getAttribute("aria-expanded")).toBe("true");
    expect(await log.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(
      true,
    );
    await switches.first().click();
    expect(await switches.last().getAttribute("aria-expanded")).toBe("true");
    await shot("incoming-320");
    await page.setViewportSize({ width: 1100, height: 750 });
    await shot("incoming-desktop");
    await rows.last().getByRole("button", { name: "Open source chat" }).click();
    await log.getByRole("button", { name: "notes.txt" }).waitFor();
    await button("Go back").click();
    await switches.last().waitFor();
    expect(await switches.first().getAttribute("aria-expanded")).toBe("false");
    expect(await switches.last().getAttribute("aria-expanded")).toBe("true");
    expect(errors).toEqual([]);
  } catch (error) {
    await shot("incoming-error").catch(() => {});
    console.log("Browser errors", errors);
    throw error;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
