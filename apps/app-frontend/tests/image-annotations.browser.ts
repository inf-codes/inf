import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page, projectMode = false) {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "annotations")
    .replace(localeMarker, "ru");
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  await page.addInitScript((projectMode) => {
    const project = { id: "atlas", name: "Atlas" };
    const agent = {
      id: "codex",
      name: "Codex",
      kind: "codex",
      enabled: true,
      available: true,
      bridge: true,
    };
    if (projectMode)
      localStorage.setItem(
        "inf.codes.providers.host.default",
        JSON.stringify({
          provider: agent.id,
          model: "test",
          modelName: agent.name,
        }),
      );
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 600;
    const context = canvas.getContext("2d");
    if (!context) throw Error();
    context.fillStyle = "#303030";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL().split(",")[1];
    const file = {
      id: "original",
      name: "test.png",
      mimeType: "image/png",
      size: atob(data).length,
    };
    const uploads: (typeof file & { data: string })[] = [];
    const now = Date.now();
    function publish(group: string) {
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: {
            host: {
              online: true,
              snapshot: {
                revision: 1,
                plugins: {
                  ...(group && {
                    settings: { scope: group.repeat(64), themes: {} },
                  }),
                  ...(projectMode && {
                    projects: [project],
                    providers: { items: [agent], turns: {} },
                  }),
                  "push-notifications": {
                    settings: {
                      desktopEnabled: false,
                      webEnabled: false,
                      mobileEnabled: false,
                      activeDeviceFirst: false,
                      defaultLevel: "all",
                      childLevel: "inherit",
                    },
                  },
                  chats: ["a", "b"].map((id) => ({
                    id,
                    title: id,
                    updatedAt: now,
                    messageCount: 1,
                  })),
                },
              },
            },
          },
        },
      });
    }
    window.addEventListener("change-group", (event) =>
      publish((event as CustomEvent<string>).detail),
    );
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") {
          document.body.dataset.original = data;
          publish(projectMode ? "" : "a");
          return;
        }
        if (message.type !== "dispatch") return;
        const { id, action, target } = message;
        let Ok: Json = null;
        const payload = action.payload as Record<string, string>;
        switch (action.action) {
          case "models":
            Ok = [
              {
                id: "test",
                name: agent.name,
                default: true,
                efforts: [],
                serviceTiers: [],
              },
            ];
            break;
          case "list":
            Ok = [{ ...project, path: "/work/atlas" }];
            break;
          case "search":
            Ok = { paths: ["design/Chart.png"] };
            break;
          case "file":
            if (
              target !== "host" ||
              payload.projectId !== project.id ||
              payload.path !== "design/Chart.png"
            )
              throw Error("Wrong source");
            Ok = { data, size: file.size, version: "a".repeat(64) };
            break;
          case "skills":
            if (payload.id !== agent.id || payload.projectId !== project.id)
              throw Error("Wrong skill scope");
            Ok = {
              supported: true,
              multiple: true,
              skills: [{ name: "review", description: "Review code" }],
            };
            break;
          case "messages":
            Ok = {
              hasMore: false,
              messages: [
                {
                  id: 1,
                  role: "user",
                  text: "Stored",
                  createdAt: now,
                  attachments: [file],
                },
              ],
            };
            break;
          case "attachment":
            Ok = { data };
            break;
          case "create":
            if (
              projectMode &&
              (target !== "host" || payload.projectId !== project.id)
            )
              throw Error("Wrong destination");
            Ok = { id: "created" };
            break;
          case "upload": {
            const { name, mimeType, uploadId, data } = payload;
            uploads.push({
              name,
              mimeType,
              id: uploadId,
              size: atob(data).length,
              data,
            });
            Ok = { offset: atob(data).length };
            break;
          }
          case "send":
            document.body.dataset.sent = JSON.stringify({
              target,
              payload,
              uploads,
            });
            Ok = {
              id: 2,
              text: payload.text,
              attachments: uploads.map(({ id, name, size, mimeType }) => ({
                id,
                name,
                size,
                mimeType,
              })),
            };
            break;
        }
        window.__infReceive?.({ type: "response", id, result: { Ok } });
      },
    };
  }, projectMode);
  await page.goto(appOrigin);
  const composer = page.locator("[data-chat-composer]");
  await composer.waitFor();
  const original = await page.locator("body").getAttribute("data-original");
  if (!original) throw Error("Missing test image");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  return {
    errors,
    composer,
    original,
    dialog,
    button,
    image: dialog.locator("img"),
    input: dialog.locator("textarea"),
  };
}

test("draw, edit, undo, recover and explicitly send the annotated pixels and editable text", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      reducedMotion: "reduce",
    });
    const { composer, errors, original, dialog, button, image, input } =
      await open(page);
    await composer.locator("input[multiple]").setInputFiles({
      name: "test.png",
      mimeType: "image/png",
      buffer: Buffer.from(original, "base64"),
    });
    const thumb = composer.getByRole("button", {
      name: "test.png",
      exact: true,
    });
    await thumb.waitFor();
    await page.keyboard.insertText("Review");
    await thumb.click();
    await button("Разметить").and(page.locator(":enabled")).waitFor();
    // Physical C produces Cyrillic small es on the Russian layout.
    await dialog.dispatchEvent("keydown", { key: "с", code: "KeyC" });
    await dialog.getByText("Заметки", { exact: false }).first().waitFor();
    await image.click({ position: { x: 4, y: 4 }, force: true });
    expect(await input.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await input.fill("Cancel");
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await composer.locator("ul[aria-label=Вложения] img").count()).toBe(
      1,
    );

    await thumb.click();
    await button("Разметить").click();
    const drag = async (x: number, y: number, x2: number, y2: number) => {
      const box = await image.boundingBox();
      if (!box) throw Error();
      await page.mouse.move(box.x + x * box.width, box.y + y * box.height);
      await page.mouse.down();
      await page.mouse.move(box.x + x2 * box.width, box.y + y2 * box.height, {
        steps: 5,
      });
      await dialog.locator(".border-dashed").waitFor();
      await page.mouse.up();
    };
    await drag(0.45, 0.5, 0.1, 0.2);
    await input.fill("First");
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await input.press("Shift+Enter");
    await page.keyboard.insertText("line");
    await input.press("Enter");
    await drag(0.6, 0.4, 0.9, 0.8);
    await input.fill("Change");
    await input.press("Enter");
    await button("Изменить заметку 2").click();
    await input.fill("Second");
    await input.press("Enter");
    await button("Удалить заметку 1").click();
    await dialog.getByText("Second").waitFor();
    await button("Отменить действие").click();
    await button("Очистить").click();
    await page.keyboard.press("Control+z");
    expect(await dialog.getByRole("listitem").count()).toBe(2);

    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = (callback) => {
        HTMLCanvasElement.prototype.toBlob = encode;
        callback(null);
      };
    });
    await page.keyboard.press("Escape");
    await dialog.getByRole("alert").waitFor();
    expect(await dialog.getByRole("listitem").count()).toBe(2);
    await button("Готово").click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await composer.locator("ul[aria-label=Вложения] img").count()).toBe(
      2,
    );
    expect(await thumb.locator("img").getAttribute("src")).toBe(
      `data:image/png;base64,${original}`,
    );
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();

    const editor = composer.locator(".ProseMirror");
    await editor.focus();
    await editor.evaluate((el) => {
      const node = el.lastChild;
      if (!node?.textContent) throw Error();
      const range = document.createRange();
      range.setStart(node, node.textContent.indexOf("Заметки"));
      range.setEnd(node, node.textContent.length);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.press("Backspace");
    expect(await editor.innerText()).not.toContain("First");
    expect(await composer.locator("ul[aria-label=Вложения] img").count()).toBe(
      2,
    );
    await page.keyboard.press("Control+z");
    await editor.getByText("First", { exact: false }).waitFor();
    await composer.locator('button[type="submit"]').click();
    const result = await page
      .locator("body[data-sent]")
      .getAttribute("data-sent");
    if (!result) throw Error();
    const { target, payload, uploads } = JSON.parse(result);
    expect(target).toBe("host");
    expect(payload).toEqual({
      id: "created",
      text: '[Image #1]Review\n[Image #2]\n\nЗаметки к файлу "test.png"\n1. First\nline\n2. Second',
      attachments: [uploads[0].id, uploads[1].id],
    });
    expect(uploads).toHaveLength(2);
    expect(uploads[0].data).toBe(original);
    expect(uploads[1].name).toBe("annotated-test.png");
    expect(
      await page.evaluate(async (data: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error();
        ctx.drawImage(img, 0, 0);
        const pixel = (x: number, y: number) =>
          [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
        // Both labels have a white glyph on a blue disc. Compare the inner
        // masks so two badges carrying the same digit cannot pass.
        const glyph = (x: number, y: number) =>
          [...ctx.getImageData(x - 6, y - 7, 12, 14).data]
            .filter((_, i) => i % 4 === 0)
            .map((r) => r > 180);
        const one = glyph(100, 120),
          two = glyph(600, 240);
        return [
          canvas.width,
          canvas.height,
          pixel(10, 10),
          pixel(150, 160),
          pixel(660, 310),
          one.includes(true),
          two.includes(true),
          one.some((v, i) => v !== two[i]),
        ];
      }, uploads[1].data),
    ).toBeOneOf(
      // Canvas backends round green to 55 or 56 when blending the 16%
      // fill over #303030. Require the same color in both rectangles.
      [55, 56].map((green) => [
        1000,
        600,
        [48, 48, 48],
        [49, green, 78],
        [49, green, 78],
        true,
        true,
        true,
      ]),
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);

test("phone taps on history target only the current draft, including a navigation during encoding", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 660 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const { composer, errors, original, dialog, button, image, input } =
      await open(page);
    const navigate = (chatId: string) =>
      page.evaluate(
        (chatId) =>
          window.__infReceive?.({
            type: "notification",
            nodeId: "host",
            chatId,
          }),
        chatId,
      );
    await navigate("a");
    const history = page.getByRole("button", { name: "test.png", exact: true });
    await history.waitFor();
    await composer.locator("textarea").fill("Draft A");
    async function mark(text: string) {
      await history.tap();
      await button("Разметить").tap();
      await button("Увеличить изображение").tap();
      await button("Перемещать изображение").tap();
      expect(
        await button("Перемещать изображение").getAttribute("aria-pressed"),
      ).toBe("true");
      await button("Вписать в экран").tap();
      const rect = await image.boundingBox();
      if (!rect) throw Error();
      await page.touchscreen.tap(rect.x + rect.width - 3, rect.y + 3);
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      await input.fill(text);
      // The native keyboard reduces the available WebView height.
      await page.setViewportSize({ width: 320, height: 320 });
      const add = button("Добавить");
      for (const element of [input, add]) {
        expect(
          await element.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.top >= 0 &&
              rect.bottom <= innerHeight &&
              el.contains(
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                ),
              )
            );
          }),
        ).toBe(true);
      }
      await add.tap();
      await page.setViewportSize({ width: 320, height: 660 });
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    await mark("Point");
    await button("Готово").tap();
    await dialog.waitFor({ state: "hidden" });
    const editor = composer.locator(".ProseMirror");
    expect(await editor.innerText()).toContain("Draft A");
    expect(await editor.innerText()).toContain("1. Point");
    expect(await composer.locator("[data-prompt-token]").count()).toBe(1);
    expect(await history.locator("img").getAttribute("src")).toBe(
      `data:image/png;base64,${original}`,
    );

    await mark("Stale");
    await page.evaluate(() => {
      let completed = 0;
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback) {
        document.body.dataset.encoding = "true";
        window.addEventListener(
          "continue",
          () =>
            encode.call(this, (blob) => {
              callback(blob);
              document.body.dataset.encoded = String(++completed);
            }),
          {
            once: true,
          },
        );
      };
    });
    await button("Готово").tap();
    await page.locator("body[data-encoding]").waitFor({ state: "attached" });
    await navigate("b");
    await dialog.waitFor({ state: "hidden" });
    await page.evaluate(() => window.dispatchEvent(new Event("continue")));
    expect(await composer.locator("textarea").inputValue()).toBe("");
    await navigate("a");
    await page.locator('body[data-encoded="1"]').waitFor({ state: "attached" });
    expect(await editor.innerText()).not.toContain("Stale");
    expect(await composer.locator("[data-prompt-token]").count()).toBe(1);

    // Re-enter the original group before the previous encoder finishes.
    const changeGroup = (group: string) =>
      page.evaluate(
        (detail) =>
          window.dispatchEvent(new CustomEvent("change-group", { detail })),
        group,
      );
    await mark("Wrong group");
    await page.evaluate(() => {
      document.body.dataset.encoding = "idle";
    });
    await button("Готово").tap();
    await page
      .locator('body[data-encoding="true"]')
      .waitFor({ state: "attached" });
    await changeGroup("b");
    await dialog.waitFor({ state: "hidden" });
    expect(await composer.locator("textarea").inputValue()).toBe("");
    await changeGroup("a");
    await editor.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("continue")));
    await page.locator('body[data-encoded="2"]').waitFor({ state: "attached" });
    expect(await editor.innerText()).toContain("1. Point");
    expect(await editor.innerText()).not.toContain("Wrong group");
    expect(await composer.locator("[data-prompt-token]").count()).toBe(1);
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test("EXIF rotation, zoom and pan keep a keyboard pin on the oriented raster", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 860, height: 680 },
      reducedMotion: "reduce",
    });
    const { composer, errors, button, image, input, dialog } = await open(page);
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 400;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error();
      ctx.fillStyle = "#e81c20";
      ctx.fillRect(0, 0, 400, 400);
      return canvas.toDataURL("image/jpeg").split(",")[1];
    });
    const data = Buffer.from(jpeg, "base64");
    // A little-endian EXIF IFD with orientation 6 (90 degrees clockwise).
    const orientation = Buffer.from(
      "ffe1002245786966000049492a0008000000010012010300010000000600000000000000",
      "hex",
    );
    const buffer = Buffer.concat([
      data.subarray(0, 2),
      orientation,
      data.subarray(2),
    ]);
    await composer
      .locator("input[multiple]")
      .setInputFiles({ name: "portrait.jpg", mimeType: "image/jpeg", buffer });
    await composer
      .getByRole("button", { name: "portrait.jpg", exact: true })
      .click();
    await button("Разметить").click();
    await button("Увеличить изображение").click();
    await button("Перемещать изображение").click();
    const before = await image.boundingBox();
    if (!before) throw Error();
    expect(before.height / before.width).toBeCloseTo(2);
    await page.mouse.move(260, 300);
    await page.mouse.down();
    await page.mouse.move(245, 400, { steps: 5 });
    await page.mouse.up();
    expect((await image.boundingBox())?.y).toBeGreaterThan(before.y + 70);
    await button("Перемещать изображение").click();
    const stage = dialog.getByRole("button", { name: /Стрелки/ });
    await stage.press("ArrowRight");
    await stage.press("Enter");
    await input.fill("Middle");
    await input.press("Enter");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const copy = composer
      .getByRole("button", { name: "annotated-portrait.png", exact: true })
      .locator("img");
    expect(
      await copy.evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error();
        ctx.drawImage(img, 0, 0);
        return [
          canvas.width,
          canvas.height,
          ctx.getImageData(20, 20, 1, 1).data[0] > 200,
          ctx.getImageData(20, 780, 1, 1).data[0] < 20,
          ctx.getImageData(208, 400, 1, 1).data[2] > 150,
        ];
      }),
    ).toEqual([400, 800, true, true, true]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("a near-full draft compresses the rendered copy or keeps the note when no encoding fits", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const remaining of [10_000, 100]) {
      const page = await browser.newPage({ reducedMotion: "reduce" });
      const { original, composer, dialog, button, input, image, errors } =
        await open(page);
      // A valid ancillary PNG chunk reserves a precise byte budget without
      // changing the decoded image or depending on real high-entropy media.
      const source = Buffer.from(original, "base64");
      const extra = Buffer.alloc(1_800_000 - remaining - source.length);
      extra.writeUInt32BE(extra.length - 12);
      extra.write("prIV", 4);
      extra.writeUInt32BE(
        Bun.hash.crc32(extra.subarray(4, -4)),
        extra.length - 4,
      );
      const buffer = Buffer.concat([
        source.subarray(0, -12),
        extra,
        source.subarray(-12),
      ]);
      await composer
        .locator("input[multiple]")
        .setInputFiles({ name: "large.png", mimeType: "image/png", buffer });
      const thumb = composer.getByRole("button", {
        name: "large.png",
        exact: true,
      });
      await thumb.click();
      await button("Разметить").click();
      await image.click({ force: true });
      await input.fill("Keep me");
      await input.press("Enter");
      await button("Готово").click();
      const files = composer.locator("ul[aria-label=Вложения] img");
      if (remaining === 100) {
        expect(await dialog.getByRole("alert").innerText()).toContain("1,8 МБ");
        await dialog.getByText("Keep me").waitFor();
        await button("Изменить заметку 1").click();
        expect(await input.inputValue()).toBe("Keep me");
        expect(await files.count()).toBe(1);
      } else {
        await dialog.waitFor({ state: "hidden" });
        expect(await files.count()).toBe(2);
        const copy = await files.nth(1).getAttribute("src");
        expect(copy).toStartWith("data:image/jpeg;base64,");
        if (!copy) throw Error();
        expect(
          Buffer.from(copy.split(",")[1], "base64").length + buffer.length,
        ).toBeLessThanOrEqual(1_800_000);
      }
      const src = await files.first().getAttribute("src");
      if (!src) throw Error();
      expect(buffer.equals(Buffer.from(src.split(",")[1], "base64"))).toBe(
        true,
      );
      expect(errors).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 20000);

test("a project image and its marked copy preserve the selected skill in the phone send payload", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const { composer, errors, original, dialog, button, image, input } =
      await open(page, true);
    await composer.getByRole("button", { name: /Выбрать проект/ }).tap();
    await page.getByRole("menuitemradio", { name: /Atlas/ }).tap();
    await composer
      .getByRole("button", { name: /Выбрать проект.*Atlas/ })
      .waitFor();
    await page
      .getByRole("menuitemradio", { name: /Atlas/ })
      .waitFor({ state: "hidden" });
    await composer.locator("textarea").tap();
    await composer.locator("textarea").fill("Проверь @Chart");
    await composer.getByRole("option", { name: /Chart/ }).tap();
    const rich = composer.locator(".ProseMirror");
    await rich.waitFor();
    await page.keyboard.insertText(" $");
    await composer.getByRole("option", { name: /review/ }).tap();
    await composer
      .getByRole("button", { name: "design/Chart.png", exact: true })
      .tap();
    await button("Разметить").tap();
    const rect = await image.boundingBox();
    if (!rect) throw Error();
    await page.touchscreen.tap(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    );
    await input.fill("Point");
    await button("Добавить").tap();
    await button("Готово").tap();
    await dialog.waitFor({ state: "hidden" });
    expect(await rich.locator("[data-prompt-token]").allTextContents()).toEqual(
      ["#1 Chart.png", "#2 annotated-Chart.png"],
    );
    expect(await page.locator("body[data-sent]").count()).toBe(0);
    await composer.locator('button[type="submit"]').tap();
    const result = await page
      .locator("body[data-sent]")
      .getAttribute("data-sent");
    if (!result) throw Error();
    const { target, payload, uploads } = JSON.parse(result);
    expect(target).toBe("host");
    expect(payload.text).toBe(
      'Проверь [Image #1] $review \n[Image #2]\n\nЗаметки к файлу "Chart.png"\n1. Point',
    );
    expect(payload.skills).toEqual([
      { name: "review", start: payload.text.indexOf("$review") },
    ]);
    expect(payload.attachments).toEqual([uploads[0].id, uploads[1].id]);
    expect(uploads[0].data).toBe(original);
    expect(uploads[1].name).toBe("annotated-Chart.png");
    expect(uploads[1].data === original).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);
