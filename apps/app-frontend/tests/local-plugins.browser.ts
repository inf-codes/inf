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

test("community browsing fetches only metadata, then native screenshots and an explicit, cancellable permission review", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "ru",
      viewport: { width: 1100, height: 800 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const origin = "https://tauri.localhost";
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push(url.origin);
        return route.abort();
      }
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
      });
    });
    const shots = await Promise.all(
      ["desktop", "phone"].map(async (device) =>
        Buffer.from(
          await Bun.file(
            join(
              import.meta.dir,
              `../../web/app/assets/terminal-${device}-ru.webp`,
            ),
          ).bytes(),
        ).toString("base64"),
      ),
    );
    await page.addInitScript(
      ({ shots }) => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            async write(items: ClipboardItem[]) {
              const png = await items[0].getType("image/png");
              const image = await createImageBitmap(png);
              document.body.dataset.copiedWidth = String(image.width);
              image.close();
            },
          },
        });
        const sha256 = "d".repeat(64);
        const source = `https://raw.githubusercontent.com/example/test-reports/${"a".repeat(40)}/dist/plugin.json`;
        const card = {
          id: "test-reports",
          title: "Отчёты о тестах",
          description:
            "Показывает результаты последнего запуска тестов в терминале проекта.",
          category: "Tools",
          version: "1.2.0",
          tags: ["reports"],
          sha256,
          source,
          screenshots: [
            {
              path: "shots/desktop.webp",
              alt: "Результаты тестов на компьютере",
            },
            { path: "shots/phone.webp", alt: "Результаты тестов на телефоне" },
          ],
        };
        const { id, title, version, description, category, tags } = card;
        const manifest = {
          api: 1,
          id,
          title,
          version,
          methods: ["summary"],
          calls: ["chats.list"],
          slot: null,
        };
        const listing = {
          marketplace: "inf-community",
          source: "https://github.com/example/test-reports",
          description,
          category,
          tags,
        };
        let publish: () => void;
        let installed = false;
        let ticket = 0;
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            async invoke(
              command: string,
              args: {
                onUpdate: { onmessage(state: unknown): void };
                id: string;
                sha256: string;
                index: number;
                ticket: string;
                install: boolean;
                url: string;
                action: { plugin: string; action: string };
              },
            ) {
              const log = document.body.dataset;
              if (command === "subscribe") {
                publish = () =>
                  args.onUpdate.onmessage({
                    local: "desktop",
                    nodes: {
                      desktop: {
                        online: true,
                        snapshot: {
                          revision: Number(installed),
                          plugins: {
                            chats: [],
                            plugins: installed
                              ? {
                                  [id]: {
                                    manifest,
                                    listing,
                                    status: "enabled",
                                    required: false,
                                    writer: "desktop",
                                    revision: 1,
                                    digest: "c".repeat(64),
                                  },
                                }
                              : {},
                          },
                        },
                      },
                    },
                  });
                publish();
              } else if (command === "community_catalog") {
                log.events = `${log.events ?? ""}C`;
                if (log.mode === "offline") throw "download";
                return !log.mode || log.mode === "empty" ? [] : [card];
              } else if (
                command === "community_screenshot" ||
                command === "review_community_plugin"
              ) {
                if (
                  args.id !== id ||
                  args.sha256 !== sha256 ||
                  Object.keys(args).sort().join() !==
                    (command === "community_screenshot"
                      ? "id,index,sha256"
                      : "id,sha256")
                )
                  log.unexpected = command;
                if (command === "community_screenshot") {
                  log.events += "S";
                  if (log.mode === "broken" && args.index === 1) throw "image";
                  return Uint8Array.from(atob(shots[args.index]), (c) =>
                    c.charCodeAt(0),
                  ).buffer;
                }
                log.events += "R";
                if (log.mode === "tampered") throw "integrity";
                return {
                  manifest,
                  ticket: String(++ticket),
                  previous: null,
                  package: { source, sha256 },
                };
              } else if (command === "finish_local_plugin") {
                if (
                  Object.keys(args).sort().join() !== "install,ticket" ||
                  args.ticket !== String(ticket)
                )
                  log.unexpected = command;
                log.events += args.install ? "Y" : "N";
                if (args.install) {
                  installed = true;
                  publish();
                }
              } else if (command === "open_web_link") {
                log.opened = args.url;
              } else if (
                command === "save_chat_image" &&
                args instanceof Uint8Array
              ) {
                const bytes = Array.from(args, (byte) =>
                  String.fromCharCode(byte),
                ).join("");
                log.savedImage = String(shots.indexOf(btoa(bytes)));
              } else if (
                command === "dispatch" &&
                args.action.plugin === "plugins"
              )
                log.unexpected = args.action.action;
              return null;
            },
          },
        });
      },
      { shots },
    );
    const capture = async (name: string) => {
      if (process.env.INF_PLUGIN_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.INF_PLUGIN_SCREENSHOTS}/${name}.png`,
          animations: "disabled",
        });
    };
    const mode = (value: string) =>
      page.evaluate((name) => {
        document.body.dataset.mode = name;
      }, value);
    const data = (key: string) =>
      page.locator("body").getAttribute(`data-${key}`);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await page.goto(`${origin}/#/plugins`);
    const submit = page.getByRole("link", { name: "Предложить плагин" });
    await submit.waitFor();
    await page.waitForFunction(() => document.body.dataset.events === "C");
    expect(
      await submit.evaluate((el) => el.nextElementSibling?.textContent),
    ).toBe("Установить из папки");
    expect(await data("events")).toBe("C");
    expect(await page.getByRole("dialog").count()).toBe(0);
    await submit.click();
    expect(await data("opened")).toBe(
      "https://github.com/inf-codes/inf/issues/new?template=plugin.yml",
    );
    await mode("offline");
    const refresh = button("Обновить каталог");
    await refresh.click();
    await page
      .getByRole("alert")
      .filter({ hasText: /Не удалось загрузить сторонние плагины/ })
      .waitFor();
    await mode("ready");
    await button("Повторить").click();
    const card = button("Подробнее о плагине Отчёты о тестах");
    await card.waitFor();
    const tools = page.getByRole("region", {
      name: "Инструменты",
      exact: true,
    });
    expect(
      await tools
        .getByRole("button", { name: "Подробнее о плагине Терминал" })
        .count(),
    ).toBe(1);
    expect(
      await tools
        .getByRole("button", { name: "Подробнее о плагине Отчёты о тестах" })
        .count(),
    ).toBe(1);
    expect(
      await page
        .getByRole("region", {
          name: /^Tools$|сообщества|Компоненты приложения/,
        })
        .count(),
    ).toBe(0);
    const author = page.getByRole("link", { name: "example", exact: true });
    await author.click();
    expect(await data("opened")).toBe(
      "https://github.com/example/test-reports",
    );
    expect(page.url()).toEndWith("#/plugins");
    await tools.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await capture("catalog");
    await button("Категория").click();
    await page
      .getByRole("menuitemradio", { name: "Инструменты", exact: true })
      .click();
    expect(await page.getByRole("main").getByRole("listitem").count()).toBe(3);
    await button("Категория · Инструменты").waitFor();
    await capture("category");
    const search = page.getByRole("searchbox");
    expect(await search.count()).toBe(1);
    await search.fill("missing");
    await page.getByText("Ничего не найдено").waitFor();
    await button("Сбросить фильтры").click();
    await search.fill("example reports");
    expect(await page.getByRole("main").getByRole("listitem").count()).toBe(1);
    expect(await data("events")).toBe("CCC");
    await mode("broken");
    await card.click();
    await page.getByText(/Скриншот недоступен/).waitFor();
    expect(page.url()).toEndWith("#/plugins/test-reports");
    expect(await page.getByRole("dialog").count()).toBe(0);
    await button("Назад").click();
    expect(await search.inputValue()).toBe("example reports");
    expect(await card.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await mode("ready");
    await button("Отчёты о тестах").click();
    const gallery = page.getByRole("region", { name: "Скриншоты" });
    await gallery.locator("img").nth(1).waitFor();
    await gallery
      .locator("img")
      .evaluateAll((images) =>
        Promise.all(images.map((el) => (el as HTMLImageElement).decode())),
      );
    await capture("community");
    expect(await data("events")).toBe("CCCSSS");
    const detailsPage = page.getByRole("main");
    const pageBackground = () =>
      detailsPage.evaluate((el) => getComputedStyle(el).backgroundColor);
    const originalBackground = await pageBackground();
    const pageFilter = () =>
      detailsPage
        .getByRole("article")
        .evaluate((el) => getComputedStyle(el).filter);
    expect(await pageFilter()).toBe("none");
    const first = gallery.getByRole("button").first();
    await first.click();
    const viewer = detailsPage.getByRole("figure");
    const image = viewer.locator("img");
    await image.evaluate((img: HTMLImageElement) => img.decode());
    await button("Увеличить изображение").waitFor();
    expect(await pageFilter()).toContain("blur(");
    expect(await pageFilter()).toContain("brightness(0.7)");
    expect(await pageBackground()).not.toBe(originalBackground);
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(
      await page.locator('[data-slot="dialog-overlay"], [inert]').count(),
    ).toBe(0);
    expect(
      await viewer.evaluate((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          rect.width < window.innerWidth &&
          rect.height < window.innerHeight &&
          style.filter === "none" &&
          style.backgroundColor === "rgba(0, 0, 0, 0)" &&
          style.backdropFilter === "none" &&
          style.pointerEvents === "none"
        );
      }),
    ).toBe(true);
    expect(await viewer.locator('[aria-keyshortcuts="C"]').count()).toBe(0);
    await page.keyboard.press("c");
    expect(await viewer.getByText(/Разметить|Разметка доступна/).count()).toBe(
      0,
    );
    expect(await viewer.locator("aside").count()).toBe(0);
    await button("Скопировать изображение").waitFor();
    const save = viewer.getByRole("link", {
      name: "Скачать оригинал изображения",
    });
    expect(await save.getAttribute("href")).toBe(
      await image.getAttribute("src"),
    );
    await capture("floating-desktop-ru");
    await button("Скопировать изображение").click();
    await page.waitForFunction(() => !!document.body.dataset.copiedWidth);
    expect(await data("copied-width")).toBe(
      await image.evaluate((img: HTMLImageElement) => String(img.naturalWidth)),
    );
    expect(
      await viewer.evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
    const fitWidth = await image.evaluate((img) => img.clientWidth);
    await page.keyboard.press("+");
    await button("Вписать в экран").waitFor();
    expect(await image.evaluate((img) => img.clientWidth)).toBeGreaterThan(
      fitWidth,
    );
    await button("Следующий скриншот").click();
    await button("Увеличить изображение").waitFor();
    expect(await image.getAttribute("alt")).toBe(
      "Результаты тестов на телефоне",
    );
    expect(await save.getAttribute("href")).toBe(
      await image.getAttribute("src"),
    );
    await save.click();
    await page.waitForFunction(() => document.body.dataset.savedImage === "1");
    await page.keyboard.press("ArrowRight");
    expect(await image.getAttribute("alt")).toBe(
      "Результаты тестов на компьютере",
    );
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
    expect(await pageFilter()).toBe("none");
    expect(await pageBackground()).toBe(originalBackground);
    expect(await first.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    expect(await page.getByRole("note").count()).toBe(0);
    await author.click();
    expect(await data("opened")).toBe(
      "https://github.com/example/test-reports",
    );
    await first.click();
    await viewer.waitFor();
    // The link must open on the same click that dismisses the screenshot.
    const sourceLink = page.getByRole("link", {
      name: "Исходный код",
      exact: true,
    });
    await sourceLink.click();
    await viewer.waitFor({ state: "detached" });
    expect(await pageFilter()).toBe("none");
    expect(await pageBackground()).toBe(originalBackground);
    expect(
      await sourceLink.evaluate((el) => el === document.activeElement),
    ).toBe(true);
    expect(await data("opened")).toBe(
      `https://github.com/example/test-reports/tree/${"a".repeat(40)}`,
    );
    expect(page.url()).toEndWith("#/plugins/test-reports");
    const review = button("Проверить права");
    await mode("tampered");
    await review.click();
    await page.getByText(/Пакет не совпадает/).waitFor();
    await mode("ready");
    await review.click();
    await page.getByText("chats.list", { exact: true }).waitFor();
    await page.getByText("d".repeat(64)).waitFor();
    expect(
      await page
        .getByRole("dialog")
        .getByText("Плагин включится на всех устройствах группы.", {
          exact: true,
        })
        .count(),
    ).toBe(1);
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return (
        dialog &&
        !dialog.hasAttribute("data-starting-style") &&
        getComputedStyle(dialog).opacity === "1"
      );
    });
    await capture("review");
    await button("Отмена").click();
    await review.waitFor();
    expect(await data("events")).toBe("CCCSSSRRN");
    await page.setViewportSize({ width: 320, height: 520 });
    await review.click();
    await page.getByText("chats.list", { exact: true }).waitFor();
    const approve = button("Установить");
    expect(
      await approve.evaluate(
        (el) => el.getBoundingClientRect().bottom <= window.innerHeight,
      ),
    ).toBe(true);
    await approve.click();
    await page
      .getByRole("switch", { name: "Отчёты о тестах", checked: true })
      .waitFor();
    await page
      .getByRole("main")
      .getByRole("heading", { name: "Отчёты о тестах" })
      .waitFor();
    await gallery.locator("img").nth(1).waitFor();
    expect(await data("events")).toBe("CCCSSSRRNRY");
    await button("Назад").click();
    expect(await card.count()).toBe(1);
    expect(await page.getByRole("main").getByRole("listitem").count()).toBe(1);
    await page.setViewportSize({ width: 1100, height: 800 });
    await search.fill("terminal");
    await button("Подробнее о плагине Терминал").click();
    await first.click();
    expect(await image.getAttribute("src")).toStartWith("/assets/");
    await save.click();
    await page.waitForFunction(() => document.body.dataset.savedImage === "0");
    await button("Закрыть изображение").click();
    await viewer.waitFor({ state: "detached" });
    expect(page.url()).toEndWith("#/plugins/terminal");
    expect(await data("unexpected")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30_000);
