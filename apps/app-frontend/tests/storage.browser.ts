import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import { contrast } from "../../../plugins/settings/palette";
import ru from "../../../plugins/storage/locales/ru.json";
import { formatSize, readUsage } from "../../../plugins/storage/model";

const size = (bytes: number, count: number) => ({
  bytes,
  count,
  partial: false,
});
const report = {
  database: size(62_451_712, 3),
  tables: {
    history: size(8_871_936, 4186),
    attachments: size(31_432_704, 46),
    images: size(16_470_016, 12),
  },
  artifacts: size(25_824_125, 37),
  browser: size(13_841_701, 182),
  allocated: 102_817_792,
};
const remote = {
  ...report,
  tables: {
    ...report.tables,
    history: size(35_000_000, 4186),
    attachments: size(600_000, 46),
  },
  browser: { ...report.browser, partial: true },
  artifacts: { ...size(0, 0), partial: true },
};
const large = {
  database: size(1_142_845_440, 3),
  tables: null,
  payloads: {
    history: { ...size(28_871_680, 100000), partial: true },
    attachments: size(681_431_040, 284),
    images: size(276_471_808, 92),
  },
  artifacts: size(345_824_125, 137),
  browser: size(231_841_701, 1824),
  allocated: 1_733_017_600,
};

async function checkMeter(page: Page, report: Json) {
  const usage = readUsage(report);
  if (!usage) throw new Error("Invalid storage fixture");
  const main = page.getByRole("main");
  const { markers, segments, card } = await main.evaluate((el) => {
    const color = (node: Element) => getComputedStyle(node).backgroundColor;
    return {
      card: color(el.querySelector("section") ?? el),
      markers: Array.from(
        el.querySelectorAll('summary > span[aria-hidden="true"]'),
        (dot) => ({ color: color(dot), text: dot.parentElement?.textContent }),
      ),
      segments: Array.from(
        el.querySelectorAll('section div[aria-hidden="true"] > span'),
        (bar) => ({
          color: color(bar),
          width: bar.getBoundingClientRect().width,
        }),
      ),
    };
  });
  const hex = (rgb: string) =>
    "#" +
    rgb
      .match(/\d+/g)
      ?.map((v) => Number(v).toString(16).padStart(2, "0"))
      .join("");
  expect(markers).toHaveLength(usage.rows.length);
  const colors: Record<string, string> = {};
  for (const [i, row] of usage.rows.entries()) {
    const { text, color } = markers[i];
    expect(text).toContain(ru.labels[row.key]);
    if (!row.partial) expect(text).toContain(formatSize(row.bytes, "ru"));
    const neutral = new Set(color.match(/\d+/g)).size === 1;
    expect(neutral).toBe(row.key === "other");
    expect(contrast(hex(color), hex(card))).toBeGreaterThanOrEqual(3);
    colors[row.key] = color;
  }
  expect(new Set(Object.values(colors)).size).toBe(markers.length);

  const measured = usage.rows.filter((row) => row.bytes > 0);
  const width = segments.reduce((sum, segment) => sum + segment.width, 0);
  expect(width).toBeGreaterThan(0);
  expect(segments).toHaveLength(measured.length);
  for (const [i, row] of measured.entries()) {
    expect(segments[i].color).toBe(colors[row.key]);
    const share = (row.bytes / usage.total) * width;
    expect(Math.abs(segments[i].width - share)).toBeLessThan(0.1);
  }
  return colors;
}

for (const phone of [true, false]) {
  const desktop = join(import.meta.dir, "../dist");
  test.skipIf(!phone && !existsSync(join(desktop, "index.html")))(
    `storage on ${phone ? "mobile" : "desktop"} refreshes only the selected machine and never opens a remote folder`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const page = await browser.newPage({
          viewport: phone
            ? { width: 390, height: 844 }
            : { width: 1240, height: 920 },
          hasTouch: phone,
          isMobile: phone,
          locale: "ru",
          reducedMotion: "reduce",
        });
        page.setDefaultTimeout(5000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const origin = phone ? appOrigin : "https://tauri.localhost/";
        const html = phone
          ? (require("../dist-mobile/page.js") as string)
              .replace(channelMarker, "storage")
              .replace(localeMarker, "ru")
          : "";
        await page.route("**/*", (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== new URL(origin).origin) return route.abort();
          if (phone)
            return route.fulfill({ contentType: "text/html", body: html });
          return route.fulfill({
            path: join(
              desktop,
              url.pathname === "/" ? "index.html" : url.pathname,
            ),
          });
        });
        await page.addInitScript(
          ({ phone, report, remote, large }) => {
            if (phone) localStorage.setItem("inf.codes.theme", "light");
            let revision = 0;
            let online = true;
            const machine = (name: string, icon: string, online: boolean) => ({
              online,
              snapshot: {
                revision,
                plugins: {
                  devices: { computer: { name, icon } },
                  chats: [],
                  plugins: { storage: { digest: null, status: "enabled" } },
                },
              },
            });
            const view = () => ({
              local: phone ? null : "laptop",
              nodes: {
                laptop: machine("MacBook Pro", "laptop", true),
                server: machine("Домашний сервер", "server", online),
                legacy: { online: true, snapshot: { revision, plugins: {} } },
              },
            });
            let publish: () => void;
            window.addEventListener("fixture", () => {
              revision++;
              publish();
            });
            window.addEventListener("connection", () => {
              online = !online;
              publish();
            });
            let calls = 0;
            const usage = (target: string) => {
              const data = document.body.dataset;
              data.calls = String(++calls);
              data.target = target;
              if (calls === 2) return null;
              if (calls === 3) return large;
              return target === "laptop" ? report : remote;
            };
            if (phone) {
              window.ReactNativeWebView = {
                postMessage(raw) {
                  const message: PageMessage = JSON.parse(raw);
                  if (message.type === "ready") {
                    publish = () =>
                      window.__infReceive?.({ type: "view", view: view() });
                    publish();
                  }
                  if (message.type === "dispatch") {
                    const { action, id, target } = message;
                    const Ok =
                      action.plugin === "storage" ? usage(target) : null;
                    window.__infReceive?.({
                      type: "response",
                      id,
                      result: { Ok },
                    });
                  }
                },
              };
              return;
            }
            Object.assign(window, {
              isTauri: true,
              __TAURI_INTERNALS__: {
                transformCallback: () => 1,
                async invoke(
                  command: string,
                  args: {
                    onUpdate: { onmessage(state: unknown): void };
                    target: string;
                    action: { plugin: string; action: string };
                  },
                ) {
                  if (command === "subscribe") {
                    publish = () => args.onUpdate.onmessage(view());
                    publish();
                  }
                  if (command === "open_storage_folder") {
                    const data = document.body.dataset;
                    data.folder = JSON.stringify(args);
                    data.opens = String(Number(data.opens ?? 0) + 1);
                  }
                  if (
                    command === "dispatch" &&
                    args.action.plugin === "storage" &&
                    args.action.action === "usage"
                  ) {
                    return usage(args.target);
                  }
                  return null;
                },
              },
            });
          },
          { phone, report, remote, large },
        );
        const button = (name: string) =>
          page.getByRole("button", { name, exact: true });
        const attr = (name: string) =>
          page.locator("body").getAttribute(`data-${name}`);
        const signal = (name: string) =>
          page.evaluate(
            (event) => window.dispatchEvent(new Event(event)),
            name,
          );
        const folder = button("Открыть папку данных");
        await page.goto(`${origin}#/settings`);
        if (phone) {
          await page.getByRole("combobox", { name: "Раздел настроек" }).tap();
          await page.getByRole("option", { name: "Хранилище" }).tap();
        } else {
          await button("Хранилище").click();
        }
        const total = page.getByRole("heading", {
          name: "Общий размер файлов",
        });
        await total.waitFor();
        expect(await attr("target")).toBe("laptop");
        await signal("fixture");
        expect(await folder.count()).toBe(phone ? 0 : 1);
        const accessible = await page.getByRole("main").ariaSnapshot();
        expect(accessible).toContain("102,1 МБ");
        expect(accessible).toContain("Вложения Сохранённые копии · 46 31,4 МБ");
        const colors = await checkMeter(page, report);
        const attachments = page.getByText("Вложения", { exact: true });
        if (phone) await attachments.tap();
        else await attachments.click();
        await page.getByText(/Картинки и документы/).waitFor();
        if (process.env.STORAGE_SCREENSHOTS) {
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: join(
              process.env.STORAGE_SCREENSHOTS,
              phone ? "phone.png" : "desktop.png",
            ),
          });
        }
        if (!phone) {
          await folder.dispatchEvent("click");
          expect(await attr("opens")).toBeNull();
          await folder.click();
          expect(await attr("folder")).toBe("{}");
          expect(await attr("opens")).toBe("1");
          await page.keyboard.press("Tab");
          await page
            .locator("summary:focus-visible")
            .filter({ has: attachments })
            .waitFor();
          await page.keyboard.press("Space");
          await page
            .getByText(/Картинки и документы/)
            .waitFor({ state: "hidden" });
        }
        expect(await attr("calls")).toBe("1");
        await button("Обновить").click();
        await page.getByText(/Не удалось измерить/).waitFor();
        await button("Обновить").click();
        await total.waitFor();
        expect(await attr("calls")).toBe("3");
        await page.getByText("Внутри базы данных").waitFor();
        await page.getByText(/От 28,8/).waitFor();
        await page.getByText(/^1,72/).waitFor();
        const grouped = await checkMeter(page, large);
        expect(grouped.artifacts).toBe(colors.artifacts);
        expect(grouped.browser).toBe(colors.browser);
        expect(Object.values(colors)).not.toContain(grouped.database);
        expect(await page.getByText("Вложения", { exact: true }).count()).toBe(
          1,
        );
        if (process.env.STORAGE_SCREENSHOTS) {
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: join(
              process.env.STORAGE_SCREENSHOTS,
              phone ? "large-phone.png" : "large-desktop.png",
            ),
          });
          if (phone) {
            await page
              .getByText("Текст сообщений", { exact: true })
              .scrollIntoViewIfNeeded();
            await page.screenshot({
              path: join(
                process.env.STORAGE_SCREENSHOTS,
                "large-phone-details.png",
              ),
            });
          }
        }
        await page.getByRole("combobox", { name: "Компьютер" }).click();
        await page.getByRole("option", { name: "Домашний сервер" }).click();
        await page.getByText(/Часть файлов/).waitFor();
        expect(await attr("target")).toBe("server");
        expect(await folder.count()).toBe(0);
        await page.getByText("Неизвестно").waitFor();
        await page.getByText(/^От 76,2/).waitFor();
        await page.getByText(/^От 13,8/).waitFor();
        expect(await checkMeter(page, remote)).toEqual(colors);
        if (!phone && process.env.STORAGE_SCREENSHOTS) {
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: join(process.env.STORAGE_SCREENSHOTS, "remote-desktop.png"),
          });
        }
        if (phone) await page.setViewportSize({ width: 320, height: 568 });
        expect(
          await page
            .getByRole("main")
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await signal("connection");
        await page.getByText(/Компьютер не в сети/).waitFor();
        expect(await total.count()).toBe(0);
        await signal("connection");
        await total.waitFor();
        expect(await attr("calls")).toBe("5");
        await page.getByRole("combobox", { name: "Компьютер" }).click();
        await page.getByRole("option", { name: "legacy" }).click();
        await page.getByText(/Хранилище недоступно/).waitFor();
        expect(await attr("calls")).toBe("5");
        expect(await folder.count()).toBe(0);
        expect(await attr("opens")).toBe(phone ? null : "1");
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    20000,
  );
}
