import { expect, test } from "bun:test";
import { join } from "node:path";
import { desktopHarness } from "./browser";

test("opt-in chat assistance waits for a visible empty composer, then inserts without sending", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `suggestion-${name}.png`),
      animations: "disabled",
    });
  const providerId = "inf.provider-codex";
  const chatId = "sample";
  let options = { enabled: false, titles: false, limit: 48000, revision: 0 };
  let cursor = 1;
  let ready = false;
  let turnId = "t";
  let observed = 0;
  const calls: string[] = [];
  const suggestion = "Show the changes as a diff.";
  const requests = () => calls.filter((item) => item === "assist").length;
  try {
    // All transport replies are local fixtures. There is no model process or account.
    await connect(page, async (method, raw) => {
      if (method === "network.list") return { configured: false, peers: [] };
      if (method === "events.list")
        return (raw as { after: number }).after < cursor
          ? [{ seq: cursor }]
          : [];
      if (method === "state.snapshot") {
        observed = cursor;
        return {
          identity: { nodeId: "a", deviceId: "desk", networkId: "n" },
          projects: [{ id: "p", path: "/sample", name: "Sample" }],
          workspaces: [{ id: "w", projectId: "p", path: "/sample" }],
          chats: [
            { id: chatId, title: "Review", workspaceId: "w", revision: 1 },
          ],
          turns: [{ id: turnId, providerId, chatId, status: "completed" }],
          messages: [
            {
              id: "m",
              chatId,
              turnId,
              role: "assistant",
              text: "The patch is ready.",
            },
          ],
          plugins: [
            {
              id: providerId,
              version: "1",
              permissions: [],
              provider: { id: providerId, name: "Codex" },
            },
          ],
          cursor,
        };
      }
      if (method === "plugin.call") {
        const { method: name, params } = raw as {
          method: string;
          params: Record<string, unknown>;
        };
        calls.push(name);
        if (name === "getProvider") return { providerId, revision: 1 };
        if (name === "assistSettings") return options;
        if (name === "configureAssist") {
          expect(params).toEqual({
            enabled: true,
            titles: false,
            limit: 12000,
            expectedRevision: 0,
          });
          options = { enabled: true, titles: false, limit: 12000, revision: 1 };
          cursor++;
          return options;
        }
        if (name === "assist") {
          expect(params).toEqual({ turnId });
          return ready
            ? { status: "ready", suggestion }
            : { status: "pending", suggestion: "" };
        }
      }
      return [];
    });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.waitFor();
    await expect.poll(() => calls.includes("assistSettings")).toBe(true);
    expect(requests()).toBe(0);
    await input.fill("Keep my draft");
    await button("Settings").click();
    await button("Chat suggestions").click();
    const save = button("Save changes");
    const limit = page.getByLabel("Context limit in characters");
    const titles = page.getByRole("switch", { name: "Automatic titles" });
    await limit.waitFor();
    expect(await save.isDisabled()).toBe(true);
    await titles.click();
    expect(await save.isEnabled()).toBe(true);
    await titles.click();
    expect(await save.isDisabled()).toBe(true);
    await page.getByRole("switch", { name: "Suggest a follow-up" }).click();
    for (const invalid of ["", "3999", "120001", "4500.5"]) {
      await limit.fill(invalid);
      expect(await limit.getAttribute("aria-invalid")).toBe("true");
      expect(await save.isDisabled()).toBe(true);
    }
    await limit.fill("12000");
    await expect
      .poll(() => page.getByText(/billable request/).isVisible())
      .toBe(true);
    await save.click();
    await page.getByText("Saved", { exact: true }).waitFor();
    expect(await save.isDisabled()).toBe(true);
    await shot("settings");
    await page.setViewportSize({ width: 320, height: 640 });
    await save.scrollIntoViewIfNeeded();
    await page.getByText(/Other sensitive text may remain/).waitFor();
    expect(
      await save.evaluate((element) => {
        const form = element.closest("form");
        return form && form.scrollWidth <= form.clientWidth;
      }),
    ).toBe(true);
    await shot("compact");
    await page.setViewportSize({ width: 1200, height: 800 });
    expect(requests()).toBe(0);
    await button("Close settings").click();
    expect(await input.inputValue()).toBe("Keep my draft");
    expect(requests()).toBe(0);
    await input.fill("");
    await expect.poll(requests).toBe(1);
    ready = true;
    cursor++;
    const insert = button(`Insert suggestion: ${suggestion}`);
    await insert.waitFor();
    expect(
      await input.evaluate(
        (field) => getComputedStyle(field, "::placeholder").opacity,
      ),
    ).toBe("0");
    expect(await input.getAttribute("aria-keyshortcuts")).toBe(
      "Tab ArrowRight Escape",
    );
    await shot("ready");
    await input.press("Tab");
    expect(await input.inputValue()).toBe(suggestion);
    await input.fill("");
    await button("Settings").click();
    const sent = requests();
    turnId = "second";
    cursor++;
    await expect.poll(() => observed).toBe(cursor);
    expect(requests()).toBe(sent);
    await button("Close settings").click();
    await insert.waitFor();
    await input.press("Escape");
    await insert.waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("");
    turnId = "third";
    cursor++;
    await insert.waitFor();
    await input.press("ArrowRight");
    expect(await input.inputValue()).toBe(suggestion);

    await input.press("ControlOrMeta+z");
    expect(await input.inputValue()).toBe("");
    turnId = "fourth";
    cursor++;
    await insert.waitFor();
    const swipe = (x: number, y: number, start = 40) =>
      input.evaluate(
        (target, [x, y, start]) => {
          const at = (clientX: number, clientY: number) =>
            new Touch({ identifier: 1, target, clientX, clientY });
          target.dispatchEvent(
            new TouchEvent("touchstart", { touches: [at(start, 20)] }),
          );
          target.dispatchEvent(
            new TouchEvent("touchend", { changedTouches: [at(x, y)] }),
          );
        },
        [x, y, start],
      );
    // Swipes from the OS back-gesture zone must not edit a chat.
    await swipe(113, 28, 20);
    expect(await input.inputValue()).toBe("");
    await swipe(32, 85);
    expect(await input.inputValue()).toBe("");
    await swipe(113, 28);
    expect(await input.inputValue()).toBe(suggestion);
    expect(calls.includes("send")).toBe(false);
    expect(errors).toEqual([]);
  } catch (reason) {
    await shot("failed");
    console.error(home, calls, errors);
    throw reason;
  } finally {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Suggestion screenshots", home);
    await browser.close();
  }
}, 20000);
