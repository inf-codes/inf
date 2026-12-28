import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

test("one image survives generation, download retry, preview and the handoff to history", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "images")
    .replace(localeMarker, "ru");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 840 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      if (route.request().url() === appOrigin)
        return route.fulfill({ contentType: "text/html", body: html });
      errors.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      // Exercise ClipboardItem serialization without touching the system clipboard.
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async write(items: ClipboardItem[]) {
            const blob = await items[0].getType("image/png");
            const bitmap = await createImageBitmap(blob);
            document.body.dataset.copied = String(bitmap.width);
            bitmap.close();
          },
        },
      });
      const now = Date.now();
      let revision = sessionStorage.getItem("reopen") ? 4 : 0;
      let attempts = 0;
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 640;
      const context = canvas.getContext("2d");
      if (!context) throw Error("Missing test canvas");
      context.fillStyle = "#345788";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL().split(",")[1];
      const size = atob(data).length;
      // Keep all activations inside the fixture. The native dialog and
      // system browser must never open on the machine running the test.
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          async invoke(command: string, args: unknown) {
            if (command === "open_web_link") {
              document.body.dataset.link = JSON.stringify(args);
            } else if (
              command === "save_chat_image" &&
              args instanceof Uint8Array
            ) {
              const encoded = Array.from(args, (byte) =>
                String.fromCharCode(byte),
              ).join("");
              document.body.dataset.exported = String(btoa(encoded) === data);
            } else {
              throw Error("Unexpected native command");
            }
          },
        },
      });
      Object.defineProperty(navigator, "canShare", {
        configurable: true,
        value: undefined,
      });
      const prompt = "Лунная ночь в горах";
      function turn(): Record<string, Json> {
        return {
          id: "turn",
          status: revision > 2 ? "completed" : "running",
          provider: "codex",
          model: "test",
          modelName: "Test model",
          activityRevision: revision,
          activities: [
            {
              kind: "imageGeneration",
              id: "image-1",
              status:
                revision > 1 ? "completed" : revision ? "generating" : "queued",
              ...(revision > 1 && {
                width: 960,
                height: 640,
                mimeType: "image/png",
                size,
                prompt,
              }),
            },
          ],
        };
      }
      function publish() {
        const chats = [
          {
            id: "1",
            title: "Illustration",
            updatedAt: now,
            messageCount: revision > 2 ? 2 : 1,
          },
        ];
        const turns: Json = revision > 3 ? {} : { "1": turn() };
        const items = [
          {
            id: "codex",
            name: "Codex",
            kind: "codex",
            enabled: true,
            available: true,
            bridge: true,
          },
        ];
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              mac: {
                online: true,
                snapshot: {
                  revision: revision + 1,
                  plugins: { chats, providers: { items, turns } },
                },
              },
            },
          },
        });
      }
      window.addEventListener("advance", () => {
        revision++;
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return publish();
          if (message.type !== "dispatch") return;
          const { id, action, target } = message;
          let Ok: Json = null;
          if (action.action === "messages") {
            const messages = [
              {
                id: 1,
                text: "Нарисуй горы ночью",
                createdAt: now,
                role: "user",
                turnId: "turn",
              },
            ];
            if (revision > 2) {
              messages.push({
                id: 2,
                text: "[Скачать оригинал](</tmp/.codex/generated_images/session/night sky.png>)\n\n[Описание](https://example.test/guide?q=demo#top)",
                createdAt: now,
                role: "assistant",
                turnId: "turn",
              });
              document.body.dataset.saved = "true";
            }
            Ok = { messages, hasMore: false };
          } else if (action.action === "details") {
            Ok = turn();
            document.body.dataset.details = "true";
          } else if (action.action === "image") {
            document.body.dataset.requested = JSON.stringify({
              target,
              action,
            });
            document.body.dataset.reads = String(++attempts);
            Ok = { data: attempts === 1 ? "bad!" : data };
          } else if (action.action === "send" || action.action === "retry") {
            throw Error("Reading a result must never submit a turn");
          }
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        },
      };
    });
    await page.goto(appOrigin);
    const advance = () =>
      page.evaluate(() => window.dispatchEvent(new Event("advance")));
    const open = () =>
      page
        .locator(".workspace-sidebar")
        .getByText("Illustration", { exact: true })
        .click();
    await open();
    const card = page.locator('[data-slot="image-generation"]');
    await card.locator("canvas").waitFor();
    expect(await card.getAttribute("data-state")).toBe("queued");
    expect(await card.innerText()).not.toContain("1024");
    await advance();
    await page
      .locator('[data-slot="image-generation"][data-state="generating"]')
      .waitFor();
    expect(await card.getAttribute("aria-busy")).toBe("true");
    expect(await page.locator("body").getAttribute("data-reads")).toBeNull();
    await advance();
    const retry = page.getByRole("button", { name: "Загрузить ещё раз" });
    await retry.waitFor();
    expect(
      JSON.parse(
        (await page.locator("body").getAttribute("data-requested")) ?? "null",
      ),
    ).toEqual({
      target: "mac",
      action: {
        plugin: "providers",
        action: "image",
        payload: { id: "1", turnId: "turn", imageId: "image-1", offset: 0 },
      },
    });
    await retry.click();
    const preview = card.getByRole("button");
    await preview.waitFor();
    expect(await card.getAttribute("data-state")).toBe("complete");
    expect(await card.innerText()).toContain("960 × 640");
    expect(
      await card
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    ).toBe(960);
    await preview.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.locator("img").waitFor();
    await dialog
      .getByRole("button", { name: "Скопировать изображение" })
      .click();
    await page
      .locator('body[data-copied="960"]')
      .waitFor({ state: "attached" });
    await advance();
    await page
      .locator("body[data-saved][data-details]")
      .waitFor({ state: "attached" });
    expect(await dialog.isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const original = page.getByRole("link", { name: "Скачать оригинал" });
    await original.waitFor();
    const src = await card.locator("img").getAttribute("src");
    if (!src) throw Error("Missing generated image");
    expect(await original.getAttribute("href")).toBe(src);
    expect(
      await original.evaluate((a) => getComputedStyle(a).textDecorationLine),
    ).toBe("underline");
    const description = page.getByRole("link", { name: "Описание" });
    await description.press("Enter");
    expect(await page.locator("body").getAttribute("data-link")).toBe(
      JSON.stringify({ url: "https://example.test/guide?q=demo#top" }),
    );
    expect(page.url()).toBe(appOrigin);
    await original.click();
    expect(await page.locator("body").getAttribute("data-exported")).toBe(
      "true",
    );
    await page.evaluate(() => {
      Object.assign(window, { isTauri: false });
    });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      original.click(),
    ]);
    expect(download.suggestedFilename()).toBe("inf-codes-image-1.png");
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk);
    expect(Buffer.concat(chunks).toString("base64")).toBe(src.split(",")[1]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 360, height: 740 });
    await advance();
    await card.getByText("Изображение готово", { exact: true }).waitFor();
    expect(await card.count()).toBe(1);
    await original.waitFor();
    await page.evaluate(() => {
      Object.defineProperties(navigator, {
        canShare: {
          value: (options: ShareData) => options.files?.length === 1,
        },
        share: {
          value: async ({ files }: ShareData) => {
            const file = files?.[0];
            if (!file) throw Error("No file to share");
            const bytes = new Uint8Array(await file.arrayBuffer());
            const encoded = Array.from(bytes, (byte) =>
              String.fromCharCode(byte),
            ).join("");
            const href = document
              .querySelector("a[download]")
              ?.getAttribute("href");
            document.body.dataset.shared = String(
              href === `data:${file.type};base64,${btoa(encoded)}`,
            );
          },
        },
      });
    });
    await original.click();
    await page
      .locator('body[data-shared="true"]')
      .waitFor({ state: "attached" });
    expect(await page.locator("body").getAttribute("data-reads")).toBe("2");
    const box = await card.locator("img").boundingBox();
    expect(box).toBeTruthy();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      expect(box.width / box.height).toBeCloseTo(1.5, 1);
    }
    await preview.click();
    const full = dialog.locator("img");
    const fullLink = dialog.getByRole("link", {
      name: "Скачать оригинал изображения",
    });
    expect(await fullLink.getAttribute("href")).toBe(src);
    expect(await fullLink.getAttribute("download")).toBe("inf-codes-image.png");
    const fit = await full.boundingBox();
    expect(fit?.width).toBeGreaterThanOrEqual(350);
    const close = dialog.getByRole("button", { name: "Закрыть изображение" });
    expect((await close.boundingBox())?.y).toBeGreaterThan(
      (fit?.y ?? 0) + (fit?.height ?? 0),
    );
    await dialog.getByRole("button", { name: "Увеличить изображение" }).click();
    expect((await full.boundingBox())?.width).toBeGreaterThanOrEqual(700);
    await full.click();
    await dialog
      .getByRole("button", { name: "Увеличить изображение" })
      .waitFor();
    // The phone can unfold and move the system bar while the viewer is open.
    const unfolded = { width: 900, height: 680 };
    const inset = 84;
    await page.setViewportSize(unfolded);
    await dialog.getByRole("button", { name: "Увеличить изображение" }).click();
    for (const edge of ["left", "right"] as const) {
      await page.evaluate(
        ({ edge, inset }) => {
          window.__infReceive?.({
            type: "bar",
            placement: {
              edge,
              inset,
              offset: 12,
              width: 56,
              top: 140,
              bottom: 24,
            },
          });
        },
        { edge, inset },
      );
      const first = await dialog
        .getByRole("button", { name: "Вписать в экран" })
        .boundingBox();
      const last = await close.boundingBox();
      if (!first || !last) throw Error("Missing image controls");
      const center = (first.x + last.x + last.width) / 2;
      expect(center).toBeCloseTo(
        (unfolded.width + (edge === "left" ? inset : -inset)) / 2,
      );
      expect(last.y).toBeGreaterThan(unfolded.height - 100);
      expect(last.y + last.height).toBeLessThanOrEqual(unfolded.height - 14);
    }
    await close.click();
    await dialog.waitFor({ state: "hidden" });
    // On a fresh read of history the link and the card mount together.
    // A failed read and one explicit retry apply to both.
    await page.evaluate(() => sessionStorage.setItem("reopen", "yes"));
    await page.setViewportSize({ width: 1100, height: 840 });
    await page.reload();
    await open();
    const retryLink = page.getByRole("button", {
      name: /Скачать оригинал.*Загрузить ещё раз/,
    });
    await retryLink.waitFor();
    expect(await retry.count()).toBe(2);
    expect(await page.locator("body").getAttribute("data-reads")).toBe("1");
    await retryLink.click();
    await original.waitFor();
    await preview.waitFor();
    expect(await original.getAttribute("href")).toBe(src);
    expect(await page.locator("body").getAttribute("data-reads")).toBe("2");

    // Scroll a saved image behind the composer, then grow the draft at the end.
    await page.setViewportSize({ width: 951, height: 480 });
    const form = page.locator("[data-chat-composer] form");
    const viewport = page.locator("section:has(> [role=log])");
    expect(
      await form.evaluate((el) => getComputedStyle(el).backdropFilter),
    ).toContain("blur(");
    await viewport.hover();
    await page.mouse.wheel(0, -300);
    const jump = page.getByRole("button", { name: "К последнему сообщению" });
    await jump.waitFor();
    const inputBox = await form.boundingBox();
    const jumpBox = await jump.boundingBox();
    if (!inputBox || !jumpBox) throw Error("Missing chat controls");
    expect(jumpBox.y + jumpBox.height).toBeLessThan(inputBox.y);
    expect(
      await viewport.evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
    await jump.click();
    await form.locator("textarea").fill("Один\nДва\nТри");
    await page.waitForFunction((start) => {
      const field = document.querySelector("[data-chat-composer] form");
      const last = document.querySelector("[role=log]");
      if (!field || !last) return false;
      const top = field.getBoundingClientRect().top;
      return top < start && last.getBoundingClientRect().bottom <= top;
    }, inputBox.y);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
