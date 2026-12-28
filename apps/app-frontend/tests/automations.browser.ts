import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk";
import { official } from "@inf.codes/plugins";
import { chromium, type Page } from "playwright-core";
import ru from "../../../plugins/automations/locales/ru.json";
import type { Plan, Task } from "../../../plugins/automations/model";
import { contrast, palette, presets } from "../../../plugins/settings/palette";
import copy from "./fixtures/automations.ru.json";

const desktopOrigin = "https://tauri.localhost";
const desktop = await Bun.file(
  join(import.meta.dir, "../dist/index.html"),
).exists();
const day = Date.UTC(2027, 0, 25, 9);
const plan: Plan = {
  title: copy.title,
  target: "source",
  timezone: "local",
  schedule: { kind: "delay", minutes: 60 },
  steps: [copy.step],
};

async function open(page: Page, mobile: boolean, group = false) {
  const origin = mobile ? appOrigin : desktopOrigin;
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "automations")
    .replace(localeMarker, "ru");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (mobile && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (!mobile && url.origin === origin)
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
      });
    return route.abort();
  });
  const entry = official.find((p) => p.manifest.id === "automations");
  await page.clock.setFixedTime(day);
  await page.addInitScript(
    ({ mobile, plan, entry, day, copy, group }) => {
      localStorage.setItem("inf.codes.language", "ru");
      let enabled = localStorage.getItem("test-enabled") !== "no";
      let confirmed = false;
      let revision = 1;
      let publishTo: (view: NetworkView) => void = () => {};
      const agent = { provider: "codex", model: "gpt-5.4" };
      const turn = { id: "turn", status: "completed", text: "", ...agent };
      const chat = {
        id: "source",
        title: copy.chat,
        messageCount: 2,
        projectId: "project",
        updatedAt: day,
      };
      const result = {
        ...chat,
        id: "result",
        title: copy.result,
        updatedAt: day - 60_000,
      };
      const local: Task[] = [];
      const remote: Task[] = [];
      let remoteOnline = true;
      const writes: Action[] = [];
      const rule = { ...plan, timezone: "Europe/Moscow" };
      if (group) {
        const base = {
          version: 1,
          source: "source",
          agent,
          projectId: "project",
          paused: false,
          notice: null,
          active: null,
          recent: [],
        };
        const run = {
          id: "run",
          chatId: "result",
          startedAt: day - 3 * 3_600_000,
          timezone: rule.timezone,
        };
        const weekday = { kind: "cron", expression: "0 9 * * 1-5" } as const;
        local.push(
          { ...base, id: "shared", plan: rule, nextAt: day + 3_600_000 },
          {
            ...base,
            id: "pipeline",
            plan: {
              ...rule,
              title: copy.weekly,
              steps: [copy.step, copy.second],
              target: "new",
              schedule: weekday,
            },
            nextAt: day + 21 * 3_600_000,
            recent: [
              { ...run, status: "completed", step: 1, total: 2, error: null },
            ],
          },
        );
        remote.push(
          {
            ...base,
            id: "shared",
            plan: {
              ...rule,
              title: copy.monitor,
              steps: [copy.check],
              timezone: "UTC",
              schedule: { kind: "cron", expression: "0 * * * *" },
            },
            nextAt: day + 3_600_000,
            recent: [
              {
                ...run,
                timezone: "UTC",
                status: "completed",
                step: 0,
                total: 1,
                error: null,
              },
            ],
          },
          {
            ...base,
            id: "pipeline",
            paused: true,
            plan: {
              ...rule,
              title: copy.audit,
              steps: [copy.check, copy.denied, copy.after],
              target: "new",
            },
            nextAt: null,
            recent: [
              {
                ...run,
                status: "failed",
                step: 1,
                total: 3,
                error: "permission_required",
              },
            ],
          },
        );
        window.addEventListener("test-more", () => {
          for (let i = 0; i < 36; i++) {
            (i % 2 ? local : remote).push({
              ...base,
              id: `many-${i}`,
              plan: { ...rule, title: `${copy.remaining[i % 4]} ${i}` },
              nextAt: day + (23 + i) * 3_600_000,
            });
          }
          publish();
        });
        window.addEventListener("test-offline", () => {
          remoteOnline = false;
          publish();
        });
        window.addEventListener("test-running", () => {
          local[0].active = {
            ...run,
            status: "running",
            step: 0,
            total: 1,
            error: null,
          };
          local[0].nextAt = null;
          publish();
        });
        window.addEventListener("test-online", () => {
          remoteOnline = true;
          remote[0].plan = { ...remote[0].plan, title: copy.updated };
          remote[0].version++;
          publish();
        });
        window.addEventListener("test-disable", () => {
          enabled = false;
          publish();
        });
        window.addEventListener("test-empty", () => {
          local.length = 0;
          remote.length = 0;
          publish();
        });
      }
      const raw = ["```automations", JSON.stringify(plan), "```"].join("\n");
      function publish() {
        const current = {
          ...entry,
          status: enabled ? "enabled" : "disabled",
          revision: ++revision,
          writer: "macbook",
        };
        publishTo({
          local: mobile ? null : "macbook",
          nodes: {
            ...(group && {
              linux: {
                online: remoteOnline,
                snapshot: {
                  revision,
                  plugins: {
                    plugins: { automations: current } as unknown as Json,
                    automations: revision,
                    chats: [{ ...chat, title: copy.otherChat }, result],
                    projects: [{ id: "project", name: copy.otherProject }],
                    providers: {
                      turns: { source: turn, result: { ...turn, id: "other" } },
                      items: [
                        {
                          id: "codex",
                          kind: "codex",
                          available: true,
                          enabled: true,
                          name: "Codex",
                        },
                      ],
                    },
                  },
                },
              },
            }),
            macbook: {
              online: true,
              snapshot: {
                revision,
                plugins: {
                  plugins: { automations: current } as unknown as Json,
                  automations: revision,
                  chats: [chat, result],
                  projects: [{ id: "project", name: copy.project }],
                  providers: {
                    turns: { source: turn, result: { ...turn, id: "other" } },
                    items: [
                      {
                        id: "codex",
                        kind: "codex",
                        available: true,
                        enabled: true,
                        name: "Codex",
                      },
                    ],
                  },
                },
              },
            },
          },
        });
      }
      function run(target: string, action: Action): Json {
        if (target !== "macbook" && (!group || target !== "linux"))
          throw Error("wrong node");
        const rows = target === "macbook" ? local : remote;
        const data = action.payload as Record<string, Json>;
        if (action.action === "messages") {
          const source = data.id === "source";
          const turnId = source ? "turn" : "other";
          return {
            hasMore: false,
            messages: [
              {
                id: 1,
                role: "user",
                turnId,
                text: source ? copy.prompt : copy.step,
                createdAt: day - 1000,
              },
              {
                id: 2,
                role: "assistant",
                turnId,
                text: source
                  ? `${copy.reply}\n\n${raw}`
                  : target === "linux"
                    ? copy.otherResult
                    : copy.resultText,
                createdAt: day,
              },
            ],
          };
        }
        if (action.action === "details") return { ...turn, id: data.turnId };
        if (action.action === "models")
          return [{ id: agent.model, name: agent.model, default: true }];
        if (action.plugin === "plugins") {
          enabled = action.action === "enable";
          localStorage.setItem("test-enabled", enabled ? "yes" : "no");
          publish();
          return null;
        }
        if (action.plugin !== "automations") return null;
        if (!enabled) throw Error("disabled action");
        if (target === "linux" && !remoteOnline) throw Error("offline action");
        if (action.action === "proposal") {
          if (data.source !== "source" || data.turnId !== "turn")
            throw Error("wrong proposal");
          return { agent, body: JSON.stringify(plan), confirmed };
        }
        if (action.action === "preview") {
          const timing = data.schedule as Plan["schedule"];
          document.body.dataset.previews = String(
            Number(document.body.dataset.previews || 0) + 1,
          );
          const now = Date.now();
          if (timing.kind === "once") {
            if (!timing.at) return { error: "date" };
            const nextAt = Date.parse(
              timing.at + (data.timezone === "UTC" ? "Z" : "+03:00"),
            );
            return nextAt > now ? { now, nextAt } : { error: "past" };
          }
          if (timing.kind === "cron" && timing.expression === "bad")
            return { error: "cron" };
          return {
            now,
            nextAt:
              timing.kind === "delay"
                ? now + timing.minutes * 60_000
                : day + 21 * 3_600_000,
          };
        }
        if (action.action === "list") return structuredClone(rows);
        if (action.action === "history") {
          const row = rows.find((row) => row.id === data.id);
          const run = row?.recent.find((run) => run.id === data.runId);
          if (!row || !run) throw Error("wrong run");
          return row.plan.steps.map((text, index) => ({
            text,
            status:
              index < run.step
                ? "completed"
                : index === run.step
                  ? run.status
                  : "not_started",
          }));
        }
        writes.push(action);
        document.body.dataset.target = target;
        document.body.dataset.writes = JSON.stringify(writes);
        if (action.action === "create") {
          if (data.source !== chat.id || data.turnId !== "turn")
            throw Error("wrong source");
          if (data.proposal) confirmed = true;
          rows.unshift({
            id: `task-${writes.length}`,
            version: 1,
            plan: data.plan as Plan,
            source: "source",
            agent,
            projectId: "project",
            paused: false,
            notice: null,
            active: null,
            recent: [],
            nextAt:
              (data.plan as Plan).schedule.kind === "cron"
                ? day + 21 * 3_600_000
                : Date.now() + 3_600_000,
          });
        } else {
          const row = rows.find((row) => row.id === data.id);
          if (!row || row.version !== data.version)
            throw Error("invalid version");
          if (action.action === "delete") rows.splice(rows.indexOf(row), 1);
          else if (action.action === "edit") row.plan = data.plan as Plan;
          else row.paused = action.action === "pause";
          row.version++;
        }
        publish();
        return true;
      }
      window.addEventListener("test-runs", () => {
        local.unshift({
          id: "weekday",
          version: 2,
          source: "source",
          agent,
          projectId: "project",
          paused: false,
          notice: null,
          plan: {
            ...rule,
            title: copy.weekly,
            target: "new",
            schedule: { kind: "cron", expression: "0 9 * * 1-5" },
            steps: [copy.step, copy.second],
          },
          active: null,
          nextAt: day + 21 * 3_600_000,
          recent: [
            {
              id: "run",
              chatId: "result",
              startedAt: day - 3 * 3_600_000,
              status: "completed",
              step: 1,
              total: 2,
              timezone: rule.timezone,
              error: null,
            },
          ],
        });
        publish();
      });
      if (mobile) {
        publishTo = (view) => window.__infReceive?.({ type: "view", view });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") publish();
            if (message.type === "dispatch") {
              const Ok = run(message.target, message.action);
              window.__infReceive?.({
                type: "response",
                id: message.id,
                result: { Ok },
              });
            }
          },
        };
      } else {
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            async invoke(
              command: string,
              args: {
                onUpdate: { onmessage(view: NetworkView): void };
                target: string;
                action: Action;
              },
            ) {
              if (command === "subscribe") {
                publishTo = (view) => args.onUpdate.onmessage(view);
                publish();
              } else if (command === "dispatch")
                return run(args.target, args.action);
              return null;
            },
          },
        });
      }
    },
    { mobile, plan, entry, day, copy, group },
  );
  await page.goto(origin);
  if (group) return;
  if (mobile)
    await page.getByRole("button", { name: copy.open, exact: true }).tap();
  await page
    .getByText(copy.chat, { exact: true })
    .filter({ visible: true })
    .first()
    .click();
}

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
        await open(page, mobile);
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
          await dialog.locator("textarea").last().fill(copy.second);
          await button(ru.up.replace("{{number}}", "2")).press("Enter");
          expect(await dialog.locator("textarea").first().inputValue()).toBe(
            copy.second,
          );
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
        await open(page, mobile, true);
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
        await event("test-running");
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
        await event("test-empty");
        await page.getByText(ru.empty, { exact: true }).waitFor();
        await capture(page, `${device}-empty`);
        await button(ru.create).click();
        await event("test-disable");
        await edit.waitFor({ state: "hidden" });
        await button(ru.title).waitFor({ state: "hidden" });
        await page.waitForURL(/#\/$/);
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
