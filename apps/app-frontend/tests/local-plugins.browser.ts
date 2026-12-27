import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { buildPackage } from "../../../plugins/plugins/build";

test("the desktop catalog reviews a folder, cancels and installs the example without a relay write", async () => {
  const example = await buildPackage(
    join(import.meta.dir, "../../../examples/chat-count"),
  );
  // A sandboxed frame can request its loader before Playwright has attached
  // its route interceptor. Serve just the production assets for this test.
  using assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const file = pathname === "/" ? "/index.html" : pathname;
      if (!/^\/(?:assets\/)?[\w.-]+$/.test(file))
        return new Response(null, { status: 404 });
      return new Response(Bun.file(join(import.meta.dir, "../dist", file)));
    },
  });
  const origin = assets.url.origin;
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "ru",
      viewport: { width: 1100, height: 780 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(
      ({ manifest, app }) => {
        let render: () => void;
        let revision = 0;
        let selected = 0;
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            async invoke(
              command: string,
              args: {
                onUpdate: { onmessage(state: unknown): void };
                action: { plugin: string; action: string };
                ticket: string;
                install: boolean;
                locale: string;
              },
            ) {
              const log = document.body.dataset;
              if (command === "subscribe") {
                render = () =>
                  args.onUpdate.onmessage({
                    local: "desktop",
                    nodes: {
                      desktop: {
                        online: true,
                        snapshot: {
                          revision,
                          plugins: {
                            chats: [],
                            plugins: revision
                              ? {
                                  [manifest.id]: {
                                    manifest,
                                    status: "enabled",
                                    required: false,
                                    writer: "desktop",
                                    revision,
                                    digest: "a".repeat(64),
                                  },
                                }
                              : {},
                          },
                        },
                      },
                    },
                  });
                render();
              } else if (command === "pick_local_plugin") {
                log.locale = args.locale;
                if (Object.keys(args).join() !== "locale")
                  log.unexpected = command;
                if (log.mode === "cancel") return null;
                if (log.mode === "invalid") throw "folder";
                return {
                  ticket: String(++selected),
                  manifest:
                    log.mode === "changed"
                      ? { ...manifest, version: "2.0.0" }
                      : manifest,
                  previous: revision
                    ? { status: "enabled", version: manifest.version }
                    : null,
                };
              } else if (command === "finish_local_plugin") {
                if (
                  Object.keys(args).sort().join() !== "install,ticket" ||
                  args.ticket !== String(selected)
                )
                  log.unexpected = command;
                log.decisions =
                  (log.decisions ?? "") + (args.install ? "Y" : "N");
                if (!args.install) return;
                if (log.mode === "changed") throw "changed";
                await new Promise((resolve) =>
                  window.addEventListener("built", resolve, { once: true }),
                );
                revision++;
                render();
              } else if (command === "dispatch") {
                if (args.action.plugin === "plugins") {
                  if (args.action.action === "bundle") return app;
                  log.unexpected = args.action.action;
                }
                if (
                  args.action.plugin === manifest.id &&
                  args.action.action === "count"
                )
                  return 3;
              }
              return null;
            },
          },
        });
      },
      { manifest: example.manifest, app: String(example.app) },
    );
    const data = (key: string) =>
      page.locator("body").getAttribute(`data-${key}`);
    const mode = (value: string) =>
      page.evaluate((name) => {
        document.body.dataset.mode = name;
      }, value);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const choose = button("Установить из папки");
    const dialog = page.getByRole("dialog");
    const search = page.getByRole("searchbox");
    await page.goto(`${origin}/#/plugins`);
    await choose.waitFor();
    await mode("cancel");
    await choose.click();
    expect(await dialog.count()).toBe(0);
    expect(await data("decisions")).toBeNull();
    await mode("invalid");
    await choose.click();
    await page
      .getByText(/Не удалось открыть inf.codes.plugin.json/)
      .first()
      .waitFor();
    await mode("review");
    await search.fill("chat-count");
    await choose.focus();
    await page.keyboard.press("Enter");
    await dialog.getByText("chats.list").waitFor();
    await dialog.getByText("chats.widgets").waitFor();
    await dialog.getByText("count", { exact: true }).waitFor();
    await dialog.getByText(/на всех устройствах группы/).waitFor();
    await dialog.locator("button:focus").waitFor();
    expect(await data("locale")).toBe("ru");
    expect(await data("decisions")).toBeNull();
    expect(
      await button("Отмена").evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await data("decisions")).toBe("N");
    expect(await search.inputValue()).toBe("chat-count");
    expect(await choose.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await choose.click();
    await button("Установить").click();
    await dialog.getByText("Собираем и устанавливаем…").waitFor();
    expect(await button("Отмена").isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await dialog.isVisible()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("built")));
    await dialog.waitFor({ state: "hidden" });
    await page
      .getByRole("switch", { name: "Счётчик чатов", checked: true })
      .waitFor();
    expect(await data("decisions")).toBe("NY");
    await button("Открыть").click();
    await page
      .getByRole("heading", { name: "Счётчик чатов", exact: true })
      .waitFor();
    expect(page.url()).toEndWith("#/plugins/chat-count");
    await button("Назад").click();
    await choose.waitFor();
    expect(await search.inputValue()).toBe("chat-count");
    await page.setViewportSize({ width: 320, height: 480 });
    await mode("changed");
    await choose.click();
    await dialog.getByText(`${example.manifest.version} → 2.0.0`).waitFor();
    expect(
      await dialog.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    expect(
      await dialog.getByRole("heading").evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        return top >= 0 && top < window.innerHeight;
      }),
    ).toBe(true);
    expect(
      await button("Обновить").evaluate(
        (el) => el.getBoundingClientRect().bottom <= window.innerHeight,
      ),
    ).toBe(true);
    const body = dialog.getByRole("region");
    await dialog.locator("button:focus").waitFor();
    expect(
      await dialog
        .getByText("chats.list")
        .evaluate(
          (el) =>
            el.getBoundingClientRect().bottom <=
            (el.closest("section")?.getBoundingClientRect().bottom ?? 0),
        ),
    ).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await body.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await page.keyboard.press("End");
    await page.waitForFunction(
      () => (document.activeElement?.scrollTop ?? 0) > 0,
    );
    await button("Обновить").click();
    await page
      .getByText(/Плагин изменился/)
      .first()
      .waitFor();
    expect(await data("decisions")).toBe("NYY");
    await mode("rebuild");
    await choose.click();
    await dialog.getByText(example.manifest.version, { exact: true }).waitFor();
    await button("Обновить").click();
    await dialog.getByText("Собираем и устанавливаем…").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("built")));
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(/обновлён и включён/).waitFor();
    expect(await data("decisions")).toBe("NYYY");
    expect(await data("unexpected")).toBeNull();
    await button("Назад").click();
    const frame = page.frameLocator('iframe[title="Счётчик чатов"]');
    await frame.getByRole("button", { name: "Посчитать чаты" }).click();
    await frame.getByText("Чатов · 3").waitFor();
    const typography = (element: Element) => {
      const { fontSize, fontFamily, color } = getComputedStyle(element);
      return { fontSize, fontFamily, color };
    };
    expect(await frame.locator("body").evaluate(typography)).toEqual(
      await page.locator(".workbench").evaluate(typography),
    );
    await page.evaluate(() => localStorage.setItem("inf.codes.language", "en"));
    await page.goto(`${origin}/?en#/plugins`);
    await button("Install from folder").click();
    await dialog.getByText(/every device in your group/).waitFor();
    expect(await data("locale")).toBe("en");
    await button("Cancel").click();
    await dialog.waitFor({ state: "hidden" });
    expect(await data("decisions")).toBe("N");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30_000);
