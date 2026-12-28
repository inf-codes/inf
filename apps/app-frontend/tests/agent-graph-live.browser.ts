import { expect, test } from "bun:test";
import { type Action, isObject } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import owners from "../../../plugins/inf-control/graph.fixture.ru.json";
import control from "../../../plugins/inf-control/locales/ru.json";
import { button, capture, pair } from "./fixtures/inf-control";

const labels = control.graph;
const graph = (page: Page) => page.locator(".graph-tree");
const owner = (page: Page) => graph(page).locator(".graph-root button");
const rows = (page: Page) => page.getByRole("dialog").getByRole("listitem");
const first = (page: Page) =>
  graph(page).locator(".graph-branch .graph-node").first();
const reviewer = (i: number) => `${owners.reviewer} ${i}`;
const task = (i: number) =>
  control.task.replace("{{id}}", `${i.toString(16).padStart(6, "0")}00`);

async function choose(page: Page, name: string) {
  const selector = page.getByRole("combobox", { name: control.computer });
  if (!(await selector.innerText()).includes(name)) {
    await selector.click();
    await page.getByRole("option", { name, exact: true }).click();
  }
}

function meter(delay: number) {
  const started = Promise.withResolvers<void>();
  const calls = { overview: 0, messages: 0 };
  const pending = { overview: 0, messages: 0 };
  const peak = { overview: 0, messages: 0 };
  return {
    calls,
    peak,
    pending,
    started,
    async wait(target: string, action: Action) {
      if (
        target !== "studio" ||
        action.plugin !== "inf-control" ||
        action.action !== "graph"
      )
        return;
      const query = isObject(action.payload) ? action.payload.query : undefined;
      if (
        !isObject(query) ||
        (query.kind !== "overview" && query.kind !== "messages")
      )
        throw Error("Unexpected graph read");
      const key = query.kind;
      calls[key]++;
      pending[key]++;
      peak[key] = Math.max(peak[key], pending[key]);
      started.resolve();
      await Bun.sleep(delay);
      pending[key]--;
    },
  };
}

async function paired(
  delayed: boolean,
  run: (
    pages: Page[],
    host: ReturnType<typeof pair>,
    meters: ReturnType<typeof meter>[],
  ) => Promise<void>,
) {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair("graph-live");
  const pc = await browser.newPage({
    locale: "ru-RU",
    viewport: { width: 1280, height: 850 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 320, height: 680 },
  });
  const pages = [pc, phone];
  const meters = [meter(delayed ? 150 : 0), meter(delayed ? 245 : 0)];
  const errors: string[] = [];
  try {
    await Promise.all(
      pages.map(async (page, i) => {
        page.setDefaultTimeout(7500);
        page.on("pageerror", (error) => errors.push(error.message));
        await host.attach(
          page,
          i === 0 ? "desktop" : "phone",
          "ru",
          meters[i].wait,
        );
      }),
    );
    await Promise.all(
      pages.map(async (page) => {
        await page
          .getByRole("navigation")
          .getByRole("button", { name: labels.title, exact: true })
          .click();
        await choose(page, owners.studio);
      }),
    );
    await run(pages, host, meters);
    expect(host.stats.sends).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await host.close();
    await browser.close();
  }
}

test("the coordinator keeps task numbers on the last page of nine and seventeen workers", async () => {
  await paired(false, async (pages) => {
    const observations = [];
    for (const [index, page] of pages.entries()) {
      for (const [name, n] of [
        [owners.studio, 17],
        [owners.lab, 9],
      ] as const) {
        await choose(page, name);
        await first(page)
          .filter({ hasText: reviewer(1) })
          .waitFor();
        const previous = button(page, labels.previousWorkers);
        const next = button(page, labels.nextWorkers);
        const focused = async () =>
          page.evaluate(() =>
            document.activeElement?.getAttribute("aria-label"),
          );
        const focus = [];
        for (let i = 9; i <= n; i += 8) {
          await next.focus();
          await page.keyboard.press("Enter");
          await first(page)
            .filter({ hasText: reviewer(i) })
            .waitFor();
          focus.push(await focused());
        }
        expect(await graph(page).locator(".graph-branch").count()).toBe(1);
        await owner(page).click();
        await rows(page)
          .last()
          .filter({ hasText: reviewer(n) })
          .waitFor();
        const items = await rows(page).allInnerTexts();
        const missing = items.filter(
          (value, i) => !value.includes(task(i + n - items.length + 1)),
        );
        await capture(page, `graph-many-${n}-${index ? "320" : "desktop"}`);
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        for (let i = n - 8; i >= 1; i -= 8) {
          await previous.focus();
          await page.keyboard.press("Space");
          await first(page)
            .filter({ hasText: reviewer(i) })
            .waitFor();
          focus.push(await focused());
        }
        observations.push({
          index,
          n,
          missing: missing.length,
          focus,
        });
      }
    }
    console.log("Worker pages", observations);
    for (const { n, missing, focus } of observations) {
      expect(missing).toBe(0);
      expect(focus).toEqual(
        n === 17
          ? [
              labels.nextWorkers,
              labels.previousWorkers,
              labels.previousWorkers,
              labels.nextWorkers,
            ]
          : [labels.previousWorkers, labels.nextWorkers],
      );
    }
  });
}, 90000);

test("continuous deliveries refresh the diagram and open coordinator history even on slow links", async () => {
  await paired(true, async (pages, host, meters) => {
    await Promise.all(meters.map((m) => m.started.promise));
    let step = 0;
    const began = performance.now();
    const publish = async () => {
      for (let i = 1; i <= 85; i++) {
        await Bun.sleep([30, 40, 45, 75][i % 4]);
        const reply = await host.request("desktop", "studio", {
          plugin: "test-graph",
          action: "advance",
          payload: i,
        });
        expect(reply).toEqual({ Ok: i });
        step = i;
      }
    };
    const stats = pages.map(() => ({ diagram: 0, opened: 0, advanced: 0 }));
    const view = async (page: Page, i: number) => {
      const stat = stats[i];
      await owner(page).waitFor();
      stat.diagram = step;
      await owner(page).click();
      const items = rows(page);
      await items.first().waitFor();
      stat.opened = step;
      const initial = await items.first().innerText();
      const initialText = initial.split("\n")[0];
      const processed = items.filter({ hasText: labels.ready });
      const completed = await processed.count();
      if (completed < 12) await processed.nth(completed).waitFor();
      await page.locator('.graph-edge[data-return="true"]').nth(5).waitFor();
      stat.advanced = step;
      expect((await items.first().innerText()).split("\n")[0]).toBe(
        initialText,
      );
    };
    const results = await Promise.allSettled([publish(), ...pages.map(view)]);
    console.log("Graph burst", {
      ms: Math.round(performance.now() - began),
      step,
      stats,
      calls: meters.map((m) => m.calls),
      peak: meters.map((m) => m.peak),
    });
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
    for (const [index, page] of pages.entries()) {
      const { diagram, opened, advanced } = stats[index];
      expect(diagram).toBeLessThan(30);
      expect(opened).toBeLessThan(45);
      expect(advanced).toBeLessThan(80);
      await owner(page).filter({ hasText: control.status.failed }).waitFor();
      await rows(page).filter({ hasText: labels.ready }).nth(11).waitFor();
      expect(
        await page.locator('.graph-edge[data-return="true"]').count(),
      ).toBe(8);
      const measured = meters[index];
      expect(measured.peak).toEqual({ overview: 1, messages: 1 });
      for (const count of Object.values(measured.calls)) {
        expect(count).toBeGreaterThan(2);
        expect(count).toBeLessThan(30);
      }
      await button(page, labels.latest).click();
      await rows(page)
        .last()
        .filter({ hasText: `${reviewer(17)} → ${owners.owner}` })
        .filter({ hasText: control.status.failed })
        .waitFor();
      await page.keyboard.press("Escape");
      await graph(page).waitFor();
    }
  });
}, 90000);
