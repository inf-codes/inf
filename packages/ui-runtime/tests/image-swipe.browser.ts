import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { mobileHarness } from "./mobile-harness";

test("phone swipes dismiss fitted images without losing a draft, zoom or annotations", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    const data = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 900;
      const pen = canvas.getContext("2d");
      if (!pen) throw Error("No 2D context");
      pen.fillStyle = "#39756e";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(",")[1];
    });
    const file = { name: "sample.png", mime: "image/png" };
    const generated = { ...file, name: "generated.png" };
    const providerId = "inf.provider-codex";
    const chatId = "chat";
    const turnId = "t";
    const state = {
      identity: { deviceId: "mac", nodeId: "mac", networkId: "n" },
      projects: [{ id: "p", name: "Atlas", path: "/Atlas" }],
      workspaces: [{ id: "w", projectId: "p", path: "/Atlas" }],
      chats: [{ id: chatId, workspaceId: "w", title: "Test", revision: 1 }],
      turns: [
        {
          id: turnId,
          chatId,
          status: "completed",
          providerId,
          attachments: [file],
          images: [generated],
        },
      ],
      messages: [
        { id: "u", turnId, chatId, role: "user", text: "Review [Image #1]" },
        { id: "a", turnId, chatId, role: "assistant", text: "Done" },
      ],
      plugins: [
        {
          id: providerId,
          provider: { id: providerId, name: "Codex" },
          permissions: [],
          version: "1.0.0",
        },
      ],
      cursor: 1,
    };
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "mac", role: "node", online: true }],
        };
      const call = params as {
        method: string;
        params: { method: string; params: { output?: boolean } };
      };
      if (call.method === "state.snapshot") return state;
      if (call.method === "views.list") return { views: [] };
      if (call.method !== "plugin.call") return [];
      if (call.params.method === "getProvider")
        return { providerId, revision: 1 };
      if (call.params.method === "attachments")
        return [{ ...(call.params.params.output ? generated : file), data }];
      return [];
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const controls = () =>
      dialog
        .getByRole("button")
        .evaluateAll((buttons) =>
          buttons.map((b) => b.getAttribute("aria-label")),
        );
    const canvas = button("Image canvas");
    const viewport = page.locator("[data-image-viewport]");
    const touch = await page.context().newCDPSession(page);
    async function swipe(
      target: Locator,
      dx: number,
      dy: number,
      mode: "single" | "cancel" | "multi" = "single",
    ) {
      await target.waitFor();
      const box = await target.boundingBox();
      if (!box) throw Error("No swipe target");
      for (let i = 0; i <= 6; i++) {
        const x = box.x + box.width / 2 + (dx * i) / 6;
        const y = box.y + box.height / 2 + (dy * i) / 6;
        await touch.send("Input.dispatchTouchEvent", {
          type: i ? "touchMove" : "touchStart",
          touchPoints:
            mode === "multi"
              ? [
                  { x, y, id: 1 },
                  { x: x + 52, y, id: 2 },
                ]
              : [{ x, y }],
        });
      }
      if (mode === "cancel") {
        const moved = await target.boundingBox();
        expect(moved?.y).toBeGreaterThan(box.y + 80);
      }
      await touch.send("Input.dispatchTouchEvent", {
        type: mode === "cancel" ? "touchCancel" : "touchEnd",
        touchPoints: [],
      });
    }

    await button(file.name).first().tap();
    await canvas.tap({ trial: true });
    const chatControls = await controls();
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Attachment previews", home);
      await page.screenshot({
        path: join(home, "message-image.png"),
        animations: "disabled",
      });
    }
    const origin = await viewport.boundingBox();
    if (!origin) throw Error("No viewport");
    await swipe(canvas, 0, 42);
    await swipe(canvas, 155, 110);
    await swipe(canvas, 0, -160);
    await swipe(canvas, 0, 145, "multi");
    await swipe(canvas, 0, 145, "cancel");
    await page.waitForFunction(
      (top) =>
        Math.abs(
          (document
            .querySelector("[data-image-viewport]")
            ?.getBoundingClientRect().top ?? -1) - top,
        ) < 1,
      origin.y,
    );
    expect(await button("Fit image").count()).toBe(0);
    await canvas.tap();
    const fit = button("Fit image");
    await fit.waitFor();
    const scroll = await viewport.evaluate((el) => el.scrollTop);
    await swipe(viewport, 0, 140);
    expect(await viewport.evaluate((el) => el.scrollTop)).toBeLessThan(scroll);
    // A rapid CDP drag can still have pending scroll and pointer events.
    // Wait for the panned viewport to settle before the next touch sequence.
    await viewport.evaluate(async (el) => {
      let last = el.scrollTop;
      let stable = 0;
      while (stable < 3) {
        await new Promise(requestAnimationFrame);
        stable = el.scrollTop === last ? stable + 1 : 0;
        last = el.scrollTop;
      }
    });
    await fit.tap();
    // Let Chrome commit the fitted layout before computing touch coordinates.
    await fit.waitFor({ state: "detached" });
    await canvas.tap({ trial: true });
    await swipe(canvas, -20, 150);
    await dialog.waitFor({ state: "detached" });

    await button(generated.name).tap();
    await button("Annotate").tap();
    await swipe(canvas, 42, 115);
    await page.getByLabel("Annotation", { exact: true }).fill("Keep this");
    await button("Cancel").tap();
    await button("Done").tap();
    await swipe(canvas, 0, 160);
    await dialog.waitFor({ state: "detached" });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(
      (detail) =>
        window.dispatchEvent(
          new CustomEvent("inf:compose", { cancelable: true, detail }),
        ),
      { chatId, text: "My draft [Image #1]", attachments: [{ ...file, data }] },
    );
    const preview = button("Preview sample.png");
    await preview.tap();
    await canvas.tap({ trial: true });
    expect(await controls()).toEqual(chatControls);
    expect(await viewport.boundingBox()).toEqual(origin);
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, "draft-image.png"),
        animations: "disabled",
      });
    await swipe(canvas, 0, 150);
    await dialog.waitFor({ state: "detached" });
    expect(await preview.isVisible()).toBe(true);
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    expect(await input.inputValue()).toBe("My draft [Image #1]");
    await preview.tap();
    await button("Annotate").tap();
    await swipe(canvas, 45, 122);
    await page
      .getByLabel("Annotation", { exact: true })
      .fill("Align this title");
    await button("Save note").tap();
    await button("Add to draft").tap();
    await dialog.waitFor({ state: "detached" });
    await button("Preview annotated-sample.png").waitFor();
    expect(await preview.isVisible()).toBe(true);
    expect(await input.inputValue()).toBe(
      "My draft [Image #1]\n\n[Image #2] Notes on sample.png\n1. Align this title",
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
