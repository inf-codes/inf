import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Action } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import ru from "../../../plugins/automations/locales/ru.json";
import renderer from "../../../plugins/chat-renderer/locales/ru.json";
import { contrast, palette, presets } from "../../../plugins/settings/palette";
import { day, desktop, openFixture, plan } from "./fixtures/automations";
import copy from "./fixtures/automations.ru.json";
import { revealChatActions } from "./fixtures/toolbar";

async function capture(page: Page, name: string) {
  if (!process.env.INF_AUTOMATIONS_PREVIEW_DIR) return;
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    () =>
      new Promise<void>((ready) =>
        requestAnimationFrame(() => requestAnimationFrame(() => ready())),
      ),
  );
  await page.screenshot({
    path: join(process.env.INF_AUTOMATIONS_PREVIEW_DIR, `${name}.png`),
    animations: "disabled",
  });
}

async function checkContrast(page: Page, device: string) {
  for (const name of ["oled", "light", "purple", "red", "dark"] as const) {
    const custom =
      name === "purple" || name === "red" ? palette(presets[name]) : undefined;
    const { colors, surfaces, text } = await page.evaluate(
      ({ name, custom }) => {
        const root = document.documentElement;
        root.dataset.theme = name;
        root.classList.toggle("dark", (custom?.mode ?? name) !== "light");
        for (const property of Array.from(root.style)) {
          if (property.startsWith("--")) root.style.removeProperty(property);
        }
        for (const [key, value] of Object.entries(custom?.variables ?? {})) {
          root.style.setProperty(key, value);
        }
        const styles = getComputedStyle(root);
        const canvas = document.createElement("canvas").getContext("2d");
        if (!canvas) throw Error("missing canvas context");
        const rgb = (css: string) => {
          canvas.fillStyle = css;
          canvas.fillRect(0, 0, 1, 1);
          return (
            "#" +
            Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3))
              .map((v) => v.toString(16).padStart(2, "0"))
              .join("")
          );
        };
        const colors = ["completed", "failed", "running"].map((status) => {
          const dot = document.querySelector(`[data-run-state="${status}"]`);
          if (!dot) throw Error(status);
          return rgb(getComputedStyle(dot).backgroundColor);
        });
        return {
          colors,
          surfaces: ["--canvas", "--card", "--popover", "--muted"].map((key) =>
            rgb(styles.getPropertyValue(key).trim()),
          ),
          text: rgb(styles.getPropertyValue("--muted-foreground").trim()),
        };
      },
      { name, custom },
    );
    expect(new Set(colors).size).toBe(3);
    for (const surface of surfaces) {
      for (const color of colors)
        expect(contrast(color, surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
    }
    if (name === "light" || name === "purple")
      await capture(page, `${device}-${name}`);
  }
}

for (const mobile of [false, true]) {
  const device = mobile ? "phone" : "desktop";
  const payload = JSON.stringify({
    display_automation: { automation_id: "Automation_SyntheticExample" },
  });
  const marker = mobile
    ? `genui ${payload}`
    : `\ue200genui\ue202${payload}\ue201`;
  const greeting = {
    ...plan,
    title: copy.greetingTitle,
    schedule: { kind: "delay" as const, minutes: 2 },
    steps: [copy.greetingStep],
  };
  const pageOptions = {
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1240, height: 840 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: "reduce" as const,
  };
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} keeps an external Codex footer inert and copyable`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage(pageOptions);
      page.setDefaultTimeout(4000);
      const reply = `${copy.promise}\n\n${marker}`;
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              document.body.dataset.copied = text;
            },
          },
        });
      });
      try {
        await openFixture(page, mobile, false, {
          prompt: copy.greeting,
          reply,
        });
        await page.getByText(ru.external.title).waitFor();
        await page.getByText(copy.promise, { exact: true }).waitFor();
        expect(await button(ru.confirm).count()).toBe(0);
        expect(await page.getByText(marker).isVisible()).toBe(false);
        await capture(page, `${device}-external`);
        await button(copy.copy).click();
        expect(await page.locator("body").getAttribute("data-copied")).toBe(
          reply,
        );
        if (mobile) await page.setViewportSize({ width: 320, height: 568 });
        const summary = page.getByText(ru.external.source);
        if (mobile) await summary.tap();
        else await summary.press("Enter");
        await page.getByText(marker, { exact: true }).waitFor();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (mobile) {
          // A disclosure can open either at the live edge or just above it.
          // Swipe to the end and check what is actually reachable above the composer.
          const touch = await page.context().newCDPSession(page);
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x: 85, y: 334 }],
          });
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: 85, y: 80 }],
          });
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
          await touch.detach();
          await page.waitForFunction(() => {
            const box = document.querySelector(
              '[data-slot="message-scroller"] section',
            );
            return (
              box && box.scrollHeight - box.clientHeight - box.scrollTop < 2
            );
          });
          const code = page.getByText(marker, { exact: true });
          expect(await code.textContent()).toBe(marker);
          for (const element of [
            code,
            button(ru.external.open),
            button(copy.copy),
          ]) {
            expect(
              await element.evaluate((node) => {
                const { top, bottom, left, right } =
                  node.getBoundingClientRect();
                const x = (left + right) / 2;
                return (
                  top >= 0 &&
                  bottom <= innerHeight &&
                  [top + 2, bottom - 2].every((y) =>
                    node.contains(document.elementFromPoint(x, y)),
                  )
                );
              }),
            ).toBe(true);
          }
          await capture(page, "phone-source-scrolled");
          await page.evaluate(() => {
            document.body.dataset.copied = "";
          });
          await button(copy.copy).tap();
          expect(await page.locator("body").getAttribute("data-copied")).toBe(
            reply,
          );
        }
        await capture(page, `${device}-source`);
        if (mobile) await button(ru.external.open).tap();
        else await button(ru.external.open).press("Enter");
        await page.getByText(ru.empty).waitFor();
        expect(
          await page.locator("body").getAttribute("data-writes"),
        ).toBeNull();
        await button(copy.back).click();
        await page.getByText(ru.external.title).waitFor();
        await page.getByText(marker, { exact: true }).waitFor();
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-disable")),
        );
        await button(ru.external.open).waitFor({ state: "hidden" });
        await page.getByText(marker, { exact: true }).waitFor();
        expect(await button(ru.title).count()).toBe(0);
      } finally {
        await browser.close();
      }
    },
    18000,
  );
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} retries a blocked Codex catalog only on explicit request`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const page = await browser.newPage(pageOptions);
        page.setDefaultTimeout(4000);
        await openFixture(page, mobile, false, {
          prompt: copy.greeting,
          reply: copy.review,
          proposal: greeting,
          error: "codex_tools_unavailable",
        });
        const message = renderer.errors.codex_tools_unavailable;
        await page.getByRole("alert").filter({ hasText: message }).waitFor();
        await capture(page, `${device}-catalog`);
        if (mobile) await page.setViewportSize({ width: 320, height: 568 });
        expect(await page.getByText(copy.greeting).count()).toBe(1);
        expect(
          await page.getByRole("button", { name: ru.confirm }).count(),
        ).toBe(0);
        expect(
          await page.locator("body").getAttribute("data-writes"),
        ).toBeNull();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-catalog-ready")),
        );
        expect(
          await page.locator("body").getAttribute("data-retries"),
        ).toBeNull();
        const retry = page.getByRole("button", {
          name: renderer.tryAgain,
          exact: true,
        });
        if (mobile) await retry.tap();
        else await retry.press("Enter");
        const confirm = page.getByRole("button", {
          name: ru.confirm,
          exact: true,
        });
        await confirm.waitFor();
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-catalog-ready")),
        );
        await page.getByText(copy.greetingStep).waitFor();
        await page.getByText(/12:02/).waitFor();
        expect(await confirm.isEnabled()).toBe(true);
        expect(await confirm.count()).toBe(1);
        await page.getByRole("button", { name: ru.edit, exact: true }).click();
        await page
          .getByRole("button", { name: ru.cancel, exact: true })
          .click();
        await confirm.waitFor();
        const retries = JSON.parse(
          (await page.locator("body").getAttribute("data-retries")) ?? "[]",
        ) as Action[];
        expect(retries).toHaveLength(1);
        expect(retries[0]).toMatchObject({
          plugin: "providers",
          action: "retry",
          payload: {
            id: "source",
            turnId: "turn",
            requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
          },
        });
        expect(
          await page.locator("body").getAttribute("data-writes"),
        ).toBeNull();
        await capture(page, `${device}-catalog-retry`);
        if (mobile) await confirm.tap();
        else await confirm.press("Enter");
        await page.getByText(ru.confirmed).waitFor();
        const writes = JSON.parse(
          (await page.locator("body").getAttribute("data-writes")) ?? "[]",
        ) as Action[];
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({
          plugin: "automations",
          action: "create",
          payload: { source: "source", turnId: "retried", proposal: true },
        });
      } finally {
        await browser.close();
      }
    },
    10000,
  );
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} leaves quoted, foreign and malformed automation text alone`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        for (const [provider, reply, providerKind, catalogKind] of [
          ["claude-code", marker, "claude", "claude"],
          ["codex", marker, undefined, "acp"],
          ["codex", marker, undefined, "missing"],
          ["codex", marker, "acp", "codex"],
          ["fixture", marker, undefined, "codex"],
          ["codex", `> ${marker}`],
          ["codex", `> ${copy.reply}\n${marker}`],
          ["codex", `    ${marker}`],
          ["codex", `\`\`\`text\n${marker}\n\`\`\``],
          ["codex", `\`${marker}\``],
          ["codex", `${copy.reply} ${marker}`],
          ["codex", `${marker}\n\n${copy.reply}`],
          ["codex", `genui ${payload.slice(0, -1)},"action":"create"}`],
        ] as const) {
          const page = await browser.newPage(pageOptions);
          page.setDefaultTimeout(3500);
          await openFixture(page, mobile, false, {
            prompt: marker,
            reply,
            provider,
            providerKind,
            catalogKind,
          });
          for (const role of ["assistant", "user"]) {
            const message = page.locator(`article[data-from="${role}"]`);
            await message.waitFor();
            expect(await message.textContent()).toContain(
              "Automation_SyntheticExample",
            );
          }
          await page.getByRole("button", { name: copy.copy }).waitFor();
          expect(await page.getByText(ru.external.title).count()).toBe(0);
          expect(
            await page.getByRole("button", { name: ru.confirm }).count(),
          ).toBe(0);
          expect(
            await page.locator("body").getAttribute("data-writes"),
          ).toBeNull();
          await page.close();
        }
      } finally {
        await browser.close();
      }
    },
    25000,
  );
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} resolves historical Codex footers across window and owner changes`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        for (const legacy of [true, false]) {
          const page = await browser.newPage(pageOptions);
          page.setDefaultTimeout(4000);
          await openFixture(page, mobile, false, {
            prompt: copy.greeting,
            reply: `${copy.promise}\n\n${marker}`,
            history: true,
            ...(legacy
              ? {}
              : {
                  provider: "fixture",
                  providerKind: "codex",
                  catalogKind: "acp",
                }),
          });
          if (mobile) await page.setViewportSize({ width: 320, height: 568 });
          const view = page.getByRole("region", { name: renderer.messages });
          const first = view.locator("li[aria-posinset='2']");
          const source = first.getByText(marker, { exact: true });
          const title = first.getByText(ru.external.title);
          const body = page.locator("body");
          async function earlier() {
            await view.locator("li[aria-posinset='20']").waitFor();
            await view.press("Home");
            await view.getByRole("button", { name: renderer.earlier }).click();
            await view.locator("li[aria-setsize='40']").first().waitFor();
            await view.press("Home");
          }
          await earlier();
          await title.waitFor();
          if (legacy) {
            await first
              .locator("aside")
              .evaluate((block) => block.scrollIntoView({ block: "start" }));
            await first
              .getByRole("button", { name: ru.external.open })
              .click({ trial: true });
            await capture(page, `${device}-scrolled-history`);
          }
          const toggle = first.getByText(ru.external.source);
          if (mobile) await toggle.tap();
          else await toggle.press("Enter");
          await source.waitFor();
          await view.press("End");
          await first.waitFor({ state: "detached" });
          await view.press("Home");
          await source.waitFor();
          await title.waitFor();
          expect(await body.getAttribute("data-first-reads")).toBe("1");
          await page.evaluate(() =>
            window.dispatchEvent(new Event("test-scope")),
          );
          await earlier();
          await page.locator('body[data-first-reads="2"]').waitFor();
          await source.waitFor();
          expect(await title.count()).toBe(0);
          expect(await body.getAttribute("data-writes")).toBeNull();
          expect(await body.getAttribute("data-proposals")).toBeNull();
          await page.close();
        }
      } finally {
        await browser.close();
      }
    },
    25000,
  );
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} only confirms the exact two-minute proposal after an owner receipt`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        for (const unknown of [false, true]) {
          const page = await browser.newPage(pageOptions);
          page.setDefaultTimeout(4000);
          await openFixture(page, mobile, false, {
            prompt: copy.greeting,
            reply: copy.review,
            proposal: greeting,
            unknown,
          });
          const button = (name: string) =>
            page.getByRole("button", { name, exact: true });
          await page.getByText(/12:02/).waitFor();
          await page.getByText(copy.greetingStep).waitFor();
          expect(
            await page.locator("body").getAttribute("data-writes"),
          ).toBeNull();
          if (!unknown) await capture(page, `${device}-greeting`);
          if (mobile) await button(ru.confirm).tap();
          else await button(ru.confirm).press("Enter");
          if (unknown) {
            await page.getByText(ru.error.unknown).waitFor();
            expect(await button(ru.confirm).isDisabled()).toBe(true);
            expect(await page.getByText(ru.confirmed).count()).toBe(0);
          } else {
            await page.getByText(ru.confirmed).waitFor();
            await capture(page, `${device}-greeting-saved`);
            await button(ru.manage).click();
            await page
              .getByRole("button", { name: new RegExp(copy.greetingTitle) })
              .waitFor();
            await capture(page, `${device}-greeting-list`);
            await button(copy.back).click();
            await page.getByText(ru.confirmed).waitFor();
            const result = page
              .locator('article[data-from="assistant"]')
              .getByText(copy.greetingResult, { exact: true });
            const publishResult = async (after: number) => {
              await page.clock.setFixedTime(day + after);
              await page.evaluate(() =>
                window.dispatchEvent(new Event("test-greeting-result")),
              );
            };
            await publishResult(119_999);
            expect(await result.count()).toBe(0);
            await publishResult(120_000);
            await result.waitFor();
            await publishResult(120_001);
            expect(await result.count()).toBe(1);
            await capture(page, `${device}-greeting-result`);
          }
          expect(
            await page.evaluate(() =>
              JSON.parse(document.body.dataset.writes ?? "[]"),
            ),
          ).toEqual([
            {
              plugin: "automations",
              action: "create",
              payload: {
                source: "source",
                turnId: "turn",
                proposal: true,
                plan: { ...greeting, timezone: "Europe/Moscow" },
              },
            },
          ]);
          await page.close();
        }
      } finally {
        await browser.close();
      }
    },
    18000,
  );
  for (const list of [false, true]) {
    const surface = list ? "list" : "proposal";
    test.skipIf(!mobile && !desktop)(
      `packaged ${device} isolates the ${surface} and pending reads across group scopes`,
      async () => {
        const browser = await chromium.launch({ channel: "chrome" });
        const page = await browser.newPage(pageOptions);
        page.setDefaultTimeout(3500);
        const button = (name: string) =>
          page.getByRole("button", { name, exact: true });
        const row = page.getByRole("button", { name: new RegExp(copy.weekly) });
        const editor = page.getByRole("dialog").last();
        const event = (name: string) =>
          page.evaluate(async (name) => {
            window.dispatchEvent(new Event(name));
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
          }, name);
        const body = page.locator("body");
        try {
          await openFixture(page, mobile, list);
          if (mobile) await page.setViewportSize({ width: 320, height: 568 });
          if (list) {
            await button(ru.title).click();
            await page.getByRole("searchbox").fill(copy.weekly);
            await row.click();
          } else {
            await button(ru.confirm).waitFor();
            const calls = await body.getAttribute("data-proposals");
            await event("test-token");
            expect(await body.getAttribute("data-proposals")).toBe(calls);
          }
          await button(ru.edit).click();
          await editor.getByLabel(ru.name).fill(copy.audit);
          // Start a read in A, then replace only settings.scope. The dispatch,
          // node, phone, chat, turn, task and revision are all reused in B.
          await event("test-hold");
          await page.locator('body[data-pending="1"]').waitFor();
          await event("test-scope");
          expect(await editor.count()).toBe(0);
          await event("test-release");
          await capture(page, `${device}-scope-${surface}`);
          expect(await editor.count()).toBe(0);
          expect(await button(ru.confirm).count()).toBe(0);
          expect(await button(ru.edit).count()).toBe(0);
          expect(await button(ru.manage).count()).toBe(0);
          if (list) {
            await page.getByText(ru.empty, { exact: true }).waitFor();
            expect(await page.getByRole("searchbox").inputValue()).toBe("");
            expect(await row.count()).toBe(0);
          } else {
            await page.getByText(copy.otherResult, { exact: true }).waitFor();
            expect(
              await page.getByText(copy.step, { exact: false }).count(),
            ).toBe(0);
          }
          await event("test-scope");
          if (list) await row.waitFor();
          else {
            await button(ru.confirm).waitFor();
            await revealChatActions(page);
            await button(ru.quick).click();
            await editor.getByLabel(ru.name).fill(copy.audit);
            await event("test-scope");
            expect(await editor.count()).toBe(0);
          }
          expect(await body.getAttribute("data-writes")).toBeNull();
          expect(await body.getAttribute("data-unexpected")).toBeNull();
        } finally {
          await browser.close();
        }
      },
      15000,
    );
  }
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} keeps an editor across navigation without refreshing hidden rows while streaming`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        locale: "ru-RU",
        viewport: mobile
          ? { width: 390, height: 844 }
          : { width: 1240, height: 840 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4500);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const search = page.getByRole("searchbox", { name: ru.search });
      const editor = page.getByRole("dialog", { name: ru.newTask });
      // Measure one compact row and the editor preview separately. Both
      // have a distinct time zone in this fixture.
      await page.addInitScript(() => {
        Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
          construct(target, args) {
            const opts = args[1];
            const row = opts?.timeZone === "UTC" && opts.month === "short";
            const draft =
              opts?.timeZone === "Pacific/Auckland" && opts.dateStyle;
            if (row || draft) {
              const counters = document.body.dataset;
              const key = row ? "times" : "draftTimes";
              counters[key] = String(Number(counters[key] || 0) + 1);
            }
            return Reflect.construct(target, args);
          },
        });
      });
      const count = () =>
        page.evaluate(() => ({
          lists: Number(document.body.dataset.lists || 0),
          rows: Number(document.body.dataset.times || 0),
          draft: Number(document.body.dataset.draftTimes || 0),
          previews: Number(document.body.dataset.previews || 0),
        }));
      const stream = () =>
        page.evaluate(async () => {
          for (let i = 0; i < 12; ++i) {
            window.dispatchEvent(new Event("test-token"));
            await new Promise(requestAnimationFrame);
          }
          await new Promise(requestAnimationFrame);
        });
      try {
        await openFixture(page, mobile, true);
        await button(ru.title).click();
        await page.getByText(ru.count.replace("{{value}}", "4")).waitFor();
        const shown = await count();
        expect(shown.lists).toBe(2);
        expect(shown.rows).toBeGreaterThan(0);
        await stream();
        expect(await count()).toEqual(shown);
        await search.fill(copy.monitor);
        await button(ru.create).click();
        await editor.getByLabel(ru.name).fill(copy.title);
        await editor.getByLabel(ru.instructions).fill(copy.step);
        await button(ru.add).click();
        await editor.locator("textarea").last().fill(copy.second);
        await editor.getByLabel(ru.timezone).selectOption("Pacific/Auckland");
        await editor.getByText(/23:00/).waitFor();
        await page.evaluate(() => {
          location.hash = "/plugins";
        });
        await editor.waitFor({ state: "hidden" });
        await page.getByRole("searchbox").waitFor();
        const hidden = await count();
        expect(hidden.draft).toBeGreaterThan(0);
        await stream();
        expect(await count()).toEqual(hidden);
        await button(ru.title).click();
        await editor.waitFor();
        expect(await editor.getByLabel(ru.name).inputValue()).toBe(copy.title);
        expect(await editor.getByLabel(ru.timezone).inputValue()).toBe(
          "Pacific/Auckland",
        );
        expect(await editor.locator("textarea").last().inputValue()).toBe(
          copy.second,
        );
        await button(ru.cancel).click();
        expect(await search.inputValue()).toBe(copy.monitor);
        if (mobile)
          await page
            .getByRole("button", { name: new RegExp(copy.monitor) })
            .tap();
        await button(ru.pause).waitFor();
        const returned = await count();
        expect(returned.lists).toBe(shown.lists + 2);
        await button(ru.pause).click();
        await button(ru.resume).waitFor();
        expect((await count()).lists).toBe(returned.lists + 1);
        if (mobile) await button(ru.close).click();
        await button(ru.create).click();
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-disable")),
        );
        await editor.waitFor({ state: "hidden" });
        await page.waitForURL(/#\/$/);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-enable")),
        );
        await button(ru.title).click();
        await search.waitFor();
        expect(await search.inputValue()).toBe("");
        expect(await editor.count()).toBe(0);
        await button(copy.back).click();
        const chats = await count();
        for (const name of [copy.chat, copy.result]) {
          if (mobile) await button(copy.open).tap();
          await page
            .getByText(name, { exact: true })
            .filter({ visible: true })
            .first()
            .click();
        }
        await stream();
        // The newly opened chat may request its own proposal preview.
        expect(await count()).toMatchObject({
          lists: chats.lists,
          rows: chats.rows,
          draft: chats.draft,
        });
      } finally {
        await browser.close();
      }
    },
    25000,
  );
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} automation proposal, pipeline, run management and toggle`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        locale: "ru-RU",
        timezoneId: "Europe/Moscow",
        reducedMotion: "reduce",
        viewport: mobile
          ? { width: 390, height: 844 }
          : { width: 1240, height: 840 },
        hasTouch: mobile,
        isMobile: mobile,
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(4000);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const writes = async (): Promise<Action[]> =>
        JSON.parse(
          (await page.locator("body").getAttribute("data-writes")) ?? "[]",
        );
      try {
        await openFixture(page, mobile);
        await button(ru.confirm).waitFor();
        await page.getByText(/13:00/).waitFor();
        expect(await writes()).toHaveLength(0);
        await capture(page, `${device}-proposal`);
        const previews = () =>
          page.locator("body").getAttribute("data-previews");
        const advance = async (minutes: number) => {
          await page.clock.setFixedTime(day + minutes * 60_000);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        };
        const before = await previews();
        await advance(10);
        await page.getByText(/13:10/).waitFor();
        expect(await previews()).toBe(before);
        if (mobile) {
          await page.setViewportSize({ width: 320, height: 568 });
          await capture(page, "compact-proposal");
          await page.setViewportSize({ width: 390, height: 844 });
          await button(ru.confirm).tap();
        } else {
          await button(ru.edit).press("Enter");
          const dialog = page.getByRole("dialog");
          await dialog.getByText(/13:10/).waitFor();
          const beforeEdit = await previews();
          await advance(20);
          await dialog.getByText(/13:20/).waitFor();
          expect(await previews()).toBe(beforeEdit);
          await dialog.getByRole("radio", { name: ru.kind.cron }).click();
          await dialog.getByRole("radio", { name: ru.new }).click();
          await button(ru.add).click();
          const steps = dialog.locator("textarea");
          await steps.nth(1).and(page.locator(":focus")).waitFor();
          await steps.nth(1).fill(copy.second);
          await button(ru.up.replace("{{number}}", "2")).press("Enter");
          await steps.first().and(page.locator(":focus")).waitFor();
          expect(await steps.first().inputValue()).toBe(copy.second);
          await button(ru.down.replace("{{number}}", "1")).click();
          await page.getByText(/09:00/).last().waitFor();
          await capture(page, `${device}-editor`);
          await dialog.getByRole("combobox", { name: ru.frequency }).click();
          await page.getByRole("option", { name: ru.custom }).click();
          await dialog.getByLabel(ru.expression).fill("bad");
          await dialog.getByText(ru.error.cron).waitFor();
          expect(
            await dialog.getByRole("button", { name: ru.confirm }).isDisabled(),
          ).toBe(true);
          await dialog.getByLabel(ru.expression).fill("0 9 * * 1-5");
          await dialog.getByRole("button", { name: ru.confirm }).click();
        }
        await page.getByText(ru.confirmed).waitFor();
        await capture(page, `${device}-confirmed`);
        expect(await writes()).toEqual([
          {
            plugin: "automations",
            action: "create",
            payload: {
              source: "source",
              turnId: "turn",
              proposal: true,
              plan: {
                ...plan,
                timezone: "Europe/Moscow",
                ...(!mobile && {
                  target: "new",
                  steps: [copy.step, copy.second],
                  schedule: { kind: "cron", expression: "0 9 * * 1-5" },
                }),
              },
            },
          },
        ]);
        await page.evaluate(() => window.dispatchEvent(new Event("test-runs")));
        await button(ru.manage).click();
        const weekly = page.getByRole("button", {
          name: new RegExp(copy.weekly),
        });
        await weekly.waitFor();
        await capture(page, `${device}-tasks`);
        if (mobile) {
          // Both groups use the same node, task revision, chat and turn IDs.
          const changeGroup = () =>
            page.evaluate(() =>
              window.dispatchEvent(new Event("test-pairing")),
            );
          await page.getByRole("searchbox").fill(copy.weekly);
          await changeGroup();
          await page.getByText(ru.empty, { exact: true }).waitFor();
          expect(await page.getByRole("searchbox").inputValue()).toBe("");
          expect(await weekly.count()).toBe(0);
          await button(copy.back).click();
          await page.getByText(copy.reply, { exact: false }).first().waitFor();
          expect(await button(ru.manage).count()).toBe(0);
          expect(await button(ru.confirm).count()).toBe(0);
          await changeGroup();
          await button(ru.manage).click();
          await weekly.waitFor();
        }
        await button(ru.create).click();
        const oneOff = page.getByRole("dialog", { name: ru.newTask });
        await oneOff.getByLabel(ru.name).fill(copy.title);
        await oneOff.getByLabel(ru.instructions).fill(copy.step);
        await oneOff.getByRole("radio", { name: ru.kind.once }).click();
        await oneOff.getByLabel(ru.timezone).selectOption("UTC");
        await oneOff.getByLabel(ru.date).fill("2027-01-25T10:45");
        await oneOff.getByText(/10:45/).waitFor();
        await capture(page, `${device}-once`);
        await advance(106);
        await oneOff.getByText(ru.error.past).waitFor();
        expect(
          await oneOff.getByRole("button", { name: ru.confirm }).isDisabled(),
        ).toBe(true);
        await button(ru.cancel).click();
        await button(copy.back).click();
        await revealChatActions(page);
        await button(ru.quick).click();
        await oneOff.getByLabel(ru.instructions).fill(copy.step);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("test-agent")),
        );
        await oneOff.getByText(ru.error.source).waitFor();
        expect(await oneOff.getByLabel(ru.instructions).inputValue()).toBe(
          copy.step,
        );
        expect(
          await oneOff.getByRole("button", { name: ru.confirm }).isDisabled(),
        ).toBe(true);
        await button(ru.cancel).click();
        await button(ru.title).click();
        await weekly.click();
        await button(ru.openChat).waitFor();
        await capture(page, `${device}-detail`);
        await button(ru.pause).click();
        await button(ru.resume).click();
        await button(ru.edit).click();
        const editing = page.getByRole("dialog", { name: ru.editTask });
        await editing.getByText(/09:00/).last().waitFor();
        if (mobile) {
          await capture(page, `${device}-editor`);
          await page.setViewportSize({ width: 320, height: 568 });
          expect(
            await editing.evaluate(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          ).toBe(true);
          await editing
            .getByText(ru.newHint, { exact: false })
            .scrollIntoViewIfNeeded();
          expect(
            await editing.evaluate((el) => {
              const hint = el.querySelector("fieldset p:last-child");
              const submit = el.querySelector("button[type=submit]");
              return (
                hint &&
                submit &&
                hint.getBoundingClientRect().bottom <
                  submit.getBoundingClientRect().top
              );
            }),
          ).toBe(true);
          await capture(page, "compact-editor");
          await page.setViewportSize({ width: 390, height: 844 });
        }
        await button(ru.remove.replace("{{number}}", "2")).click();
        await button(ru.save).click();
        await button(ru.openChat).click();
        await page.getByText(copy.resultText, { exact: true }).waitFor();
        await revealChatActions(page);
        await button(ru.quick).click();
        await page.getByRole("dialog", { name: ru.newTask }).waitFor();
        await button(ru.cancel).click();
        await button(ru.title).click();
        if (mobile && !(await button(ru.delete).isVisible()))
          await weekly.click();
        await button(ru.delete).click();
        await button(ru.deleteTask).click();
        await weekly.waitFor({ state: "hidden" });
        expect((await writes()).map((item) => item.action)).toEqual([
          "create",
          "pause",
          "resume",
          "edit",
          "delete",
        ]);
        await page.evaluate(() => {
          location.hash = "/settings/automations/tasks";
        });
        await button(ru.manage).waitFor();
        await capture(page, `${device}-settings`);
        await button(copy.plugins).click();
        await page.getByRole("searchbox").fill(ru.title);
        const toggle = page.getByRole("switch", { name: ru.title });
        expect(await toggle.isChecked()).toBe(true);
        await capture(page, `${device}-plugin`);
        await toggle.click();
        expect(await toggle.isChecked()).toBe(false);
        await page.reload();
        await page.getByRole("searchbox").fill(ru.title);
        expect(await toggle.isChecked()).toBe(false);
        await button(copy.back).click();
        expect(await button(ru.title).count()).toBe(0);
        await revealChatActions(page);
        expect(await button(ru.quick).count()).toBe(0);
        expect(errors).toEqual([]);
      } catch (e) {
        await capture(page, `${device}-error`);
        console.log(
          errors,
          (await page.locator("body").innerText()).slice(-1100),
        );
        throw e;
      } finally {
        await browser.close();
      }
    },
    25000,
  );
}

for (const mobile of [false, true]) {
  const device = mobile ? "phone" : "desktop";
  test.skipIf(!mobile && !desktop)(
    `packaged ${device} group page keeps owners, filters, runs and offline rows separate`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      const page = await browser.newPage({
        locale: "ru-RU",
        timezoneId: "Europe/Moscow",
        reducedMotion: "reduce",
        viewport: mobile
          ? { width: 390, height: 844 }
          : { width: 1240, height: 840 },
        hasTouch: mobile,
        isMobile: mobile,
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(4500);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const row = (name: string) =>
        page.getByRole("button", { name: new RegExp(name) });
      const event = (name: string) =>
        page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
      const search = page.getByRole("searchbox", { name: ru.search });
      const choose = async (label: string, value: string) => {
        await page.getByRole("combobox", { name: label, exact: true }).click();
        await page.getByRole("option", { name: value, exact: true }).click();
      };
      try {
        await openFixture(page, mobile, true);
        await button(ru.title).click();
        await row(copy.weekly).waitFor();
        await row(copy.audit).waitFor();
        expect(
          await page
            .getByRole("main", { name: ru.title })
            .getByRole("listitem")
            .filter({ has: page.getByRole("button", { pressed: false }) })
            .count(),
        ).toBe(mobile ? 4 : 3);
        await capture(page, `${device}-group`);
        await row(copy.audit).click();
        await page
          .getByRole("button", {
            expanded: false,
            name: new RegExp(
              ru.failedAt.replace("{{number}}", "2").replace("{{total}}", "3"),
            ),
          })
          .click();
        await page.getByText(ru.status.not_started, { exact: false }).waitFor();
        await capture(page, `${device}-failure`);
        expect(await button(ru.resume).count()).toBe(0);
        await button(ru.restart).click();
        const restart = page.getByRole("dialog", { name: ru.restart });
        await restart.getByText(ru.restartHint).waitFor();
        await restart.getByText(/13:00/).waitFor();
        await restart
          .getByRole("button", { name: ru.confirmRestart })
          .waitFor();
        await capture(page, `${device}-restart`);
        await button(ru.cancel).click();
        expect(
          await page.locator("body").getAttribute("data-writes"),
        ).toBeNull();
        if (mobile) await button(ru.close).click();
        await event("test-queued");
        await row(copy.title).click();
        await page
          .getByRole("button", {
            expanded: false,
            name: new RegExp(ru.status.queued),
          })
          .click();
        const step = ru.step.replace("{{number}}", "1");
        await page
          .getByText(`${step} · ${ru.status.queued}`, { exact: true })
          .waitFor();
        await capture(page, `${device}-queued`);
        await event("test-running");
        await page
          .getByText(`${step} · ${ru.status.running}`, { exact: true })
          .waitFor();
        if (mobile) await button(ru.close).click();
        await page.locator('[data-run-state="running"]').first().waitFor();
        await capture(page, `${device}-running`);
        await checkContrast(page, device);
        await choose(ru.type, ru.filters.pipeline);
        expect(await row(copy.title).count()).toBe(0);
        await choose(ru.computer, "linux");
        expect(await row(copy.weekly).count()).toBe(0);
        await choose(ru.state, ru.status.failed);
        await search.fill(copy.audit);
        await button(copy.plugins).click();
        await button(ru.title).click();
        await row(copy.audit).waitFor();
        expect(await search.inputValue()).toBe(copy.audit);
        await event("test-offline");
        await page.getByText(ru.outdated, { exact: true }).waitFor();
        if (mobile) await row(copy.audit).click();
        expect(await button(ru.restart).isDisabled()).toBe(true);
        await capture(page, `${device}-offline`);
        if (mobile) await button(ru.close).click();
        await search.fill("none");
        await button(ru.clear).click();
        await event("test-online");
        await row(copy.updated).waitFor();
        expect(await row(copy.monitor).count()).toBe(0);
        await button(ru.create).click();
        const edit = page.getByRole("dialog", { name: ru.newTask });
        await choose(ru.computer, "macbook");
        await choose(ru.source, copy.chat);
        await choose(ru.computer, "linux");
        await choose(ru.source, copy.otherChat);
        await edit.getByLabel(ru.name).fill(copy.monitor);
        await edit.getByLabel(ru.instructions).fill(copy.check);
        await edit.getByText(/13:00/).waitFor();
        await capture(page, `${device}-new`);
        await button(ru.confirm).click();
        await row(copy.monitor).waitFor();
        expect(await page.locator("body").getAttribute("data-target")).toBe(
          "linux",
        );
        await row(copy.updated).click();
        await button(ru.openChat).click();
        await page.getByText(copy.otherResult, { exact: true }).waitFor();
        await button(ru.title).click();
        if (mobile) await button(ru.close).click();
        await event("test-more");
        await page.getByText(ru.count.replace("{{value}}", "41")).waitFor();
        if (mobile) await page.setViewportSize({ width: 320, height: 568 });
        const last = row(`${copy.remaining[3]} 35`);
        await last.scrollIntoViewIfNeeded();
        expect(
          await page
            .getByRole("main", { name: ru.title })
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        ).toBe(true);
        await capture(page, `${device}-long`);
        await last.click();
        await button(ru.edit).waitFor();
        if (mobile) {
          await button(ru.close).click();
          await page.setViewportSize({ width: 390, height: 844 });
        }
        await event("test-full");
        await page.getByText(ru.count.replace("{{value}}", "48")).waitFor();
        await page.getByText(ru.limit, { exact: true }).waitFor();
        expect(await button(ru.create).isDisabled()).toBe(true);
        await event("test-empty");
        await page.getByText(ru.empty, { exact: true }).waitFor();
        await capture(page, `${device}-empty`);
        await button(ru.create).click();
        await event("test-disable");
        await edit.waitFor({ state: "hidden" });
        await button(ru.title).waitFor({ state: "hidden" });
        await page.waitForURL(/#\/$/);
        await revealChatActions(page);
        expect(await button(ru.quick).count()).toBe(0);
        expect(errors).toEqual([]);
      } catch (e) {
        await capture(page, `${device}-group-error`);
        console.log(
          errors,
          (await page.locator("body").innerText()).slice(-900),
        );
        throw e;
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}

test.each(desktop ? [false, true] : [true])(
  "the automation source picker renders a window of completed chats (touch %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 320, height: 568 }
          : { width: 1152, height: 760 },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4500);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await openFixture(page, mobile, true, undefined, 2000);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button(ru.title).click();
      await button(ru.create).click();
      const dialog = page.getByRole("dialog", { name: ru.newTask });
      const field = (name: string) =>
        dialog.getByRole("combobox", { name, exact: true });
      const target = field(ru.computer);
      await target.click();
      await page.getByRole("option", { name: "macbook", exact: true }).click();
      const source = field(ru.source);
      if (mobile) await source.tap();
      else await source.press("Enter");
      const rows = page.locator(
        '[data-slot="select-item"][aria-setsize="2000"]',
      );
      await rows.first().waitFor();
      expect(await rows.count()).toBeLessThan(50);
      await page.locator('[data-slot="select-content"]:focus-within').waitFor();
      await page.keyboard.press("End");
      const last = page.getByRole("option", {
        name: "Source 2000",
        exact: true,
      });
      await last.and(page.locator(":focus")).waitFor();
      expect(await last.getAttribute("aria-posinset")).toBe("2000");
      if (mobile) await last.tap();
      else await page.keyboard.press("Enter");
      await source.getByText("Source 2000", { exact: true }).waitFor();
      await source.click();
      await page.locator('[data-slot="select-content"]:focus-within').waitFor();
      await page.keyboard.press("Home");
      await page.keyboard.press("Escape");
      expect(await source.textContent()).toContain("Source 2000");
      await source.and(page.locator(":focus")).waitFor();
      // Keep a prefix during an update, then clear it on blur and on reopen.
      await source.press("a");
      await source.getByText("Atlas", { exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("test-agent")));
      await source.press("q");
      await source.getByText("Aqua", { exact: true }).waitFor();
      await target.focus();
      await source.press("q");
      await source.getByText("Quartz", { exact: true }).waitFor();
      const focus = (name: string) =>
        page
          .getByRole("option", { name, exact: true })
          .and(page.locator(":focus"))
          .waitFor();
      for (const [letter, name] of [
        ["a", "Atlas"],
        ["q", "Quartz"],
      ]) {
        await source.press("Enter");
        await page
          .locator('[data-slot="select-content"]:focus-within')
          .waitFor();
        await page.keyboard.press(letter);
        await focus(name);
        await page.keyboard.press("Escape");
        await source.and(page.locator(":focus")).waitFor();
      }
      await source.click();
      await rows.first().waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("test-scope")));
      await dialog.waitFor({ state: "hidden" });
      expect(await rows.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);
