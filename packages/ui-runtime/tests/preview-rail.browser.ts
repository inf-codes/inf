import { expect, test } from "bun:test";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("the message rail tracks both directions after elastic scrolling, previews and jumps", async () => {
  const { browser, connect, errors } = await desktopHarness();
  try {
    for (const count of [6, 18]) {
      const page = await browser.newPage();
      await page.setViewportSize({
        width: 1150,
        height: count === 6 ? 770 : 470,
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      if (count === 18) {
        // WKWebView can lay out the shortened list before React replaces its
        // spacers. Force that intermediate layout in Chromium as well.
        await page.addInitScript(() => {
          const remove = Node.prototype.removeChild;
          Node.prototype.removeChild = function <T extends Node>(child: T) {
            const result = remove.call(this, child) as T;
            if (
              child instanceof HTMLElement &&
              child.hasAttribute("data-virtual-row")
            )
              void document.querySelector("[data-slot=message-viewport]")
                ?.scrollTop;
            return result;
          };
        });
      }
      const chatId = "review";
      const state: Snapshot = {
        identity: { deviceId: "Mac", nodeId: "node", networkId: "mesh" },
        cursor: 1,
        projects: [{ id: "project", path: "/Atlas", name: "Atlas" }],
        workspaces: [{ id: "workspace", path: "/Atlas", projectId: "project" }],
        chats: [
          {
            id: chatId,
            workspaceId: "workspace",
            revision: 1,
            title: "Review",
            archived: false,
          },
        ],
        plugins: [],
        turns: [],
        messages: [],
      };
      for (let i = 0; i < count; i++) {
        const id = `turn-${i}`;
        state.turns.push({
          id,
          chatId,
          status: "completed",
          providerId: "provider",
        });
        state.messages.push(
          {
            id: `prompt-${id}`,
            chatId,
            turnId: id,
            role: "user",
            text: `Review ${i}`,
          },
          {
            id: `reply-${id}`,
            chatId,
            turnId: id,
            role: "assistant",
            text: "A longer explanation with several lines. ".repeat(
              20 + i * 2,
            ),
          },
        );
      }
      await connect(page, async (method, raw) => {
        if (method === "state.snapshot") return state;
        if (method === "events.list") return [];
        if (method === "network.list")
          return {
            ...state.identity,
            peers: [],
            configured: false,
            owner: true,
          };
        if (
          method === "plugin.call" &&
          (raw as { method: string }).method === "queued"
        )
          return [];
        throw Error("Unavailable");
      });
      const viewport = page.locator("[data-slot=message-viewport]");
      const nav = page.getByRole("navigation", { name: "Message navigation" });
      const last = state.messages.length - 1;
      const scroll = (fraction: number) =>
        viewport.evaluate((el, fraction) => {
          el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
        }, fraction);
      const active = async (index: number) => {
        const button = nav.locator(
          `[data-rail-index="${index}"][aria-current=location]`,
        );
        await button.waitFor();
        expect(
          await button.evaluate((el) => {
            const rail = el.parentElement;
            const tick = el.querySelector("[data-slot=preview-rail-tick]");
            if (!rail || !tick) return false;
            const bounds = rail.getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            const width = tick.getBoundingClientRect().width;
            return (
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom &&
              [...rail.querySelectorAll("[data-slot=preview-rail-tick]")].every(
                (other) =>
                  tick === other || width > other.getBoundingClientRect().width,
              )
            );
          }),
        ).toBe(true);
      };
      await active(last);
      expect(
        await nav.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(count === 18);
      await scroll(0);
      await active(0);
      // Chromium clamps scrollTop. Reproduce the negative value that WebKit
      // reports at the top of a history during the elastic part of a gesture.
      await viewport.evaluate((el) => {
        const original = Object.getOwnPropertyDescriptor(
          Element.prototype,
          "scrollTop",
        );
        if (!original) throw Error("No native scrollTop accessor");
        Object.defineProperty(el, "scrollTop", {
          configurable: true,
          value: -26,
        });
        el.dispatchEvent(new Event("scroll"));
        Object.defineProperty(el, "scrollTop", original);
      });
      await scroll(0.5);
      await nav
        .locator(
          `[aria-current=location]:not([data-rail-index="0"]):not([data-rail-index="${last}"])`,
        )
        .waitFor();
      await scroll(1);
      await active(last);
      await scroll(0);
      await active(0);
      await nav.locator('[data-rail-index="0"]').click();
      await scroll(1);
      await active(last);
      await scroll(0);
      await active(0);
      await page.getByRole("button", { name: "Jump to latest" }).click();
      await active(last);
      await page.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
