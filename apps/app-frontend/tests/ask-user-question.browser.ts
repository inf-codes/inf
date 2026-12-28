import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function openChat(page: Page, longList = false) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "questions")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript((longList) => {
    const plugin = "ask-user-question";
    const now = Date.now();
    const chats = ["Календарь", "Заметки"].map((title, index) => ({
      id: String(index + 1),
      title,
      updatedAt: now - index,
      messageCount: 1,
    }));
    const fields: Json[] = [
      {
        id: "q0",
        prompt: "Как показывать события?",
        shortLabel: "Вид календаря",
        required: true,
        multiSelect: false,
        allowFreeText: true,
        options: [
          {
            label: "Неделя",
            value: "q0o0",
            description: "Сравнивать дни и находить свободное время",
            preview: "**Понедельник** · 12:00 Встреча",
          },
          {
            label: "Список",
            value: "q0o1",
            description: "Видеть ближайшие события по порядку",
          },
        ],
      },
      {
        id: "q1",
        prompt: "Когда напоминать о встрече?",
        shortLabel: "Напоминания",
        required: true,
        multiSelect: true,
        allowFreeText: true,
        options: [
          {
            label: "За час",
            value: "q1o0",
            description: "Оставить время на дорогу",
          },
          ...(longList
            ? [15, 10].map((minutes) => ({
                value: `reminder-${minutes}`,
                label: `За ${minutes} минут`,
                description:
                  "Проверьте, все ли участники получили повестку и ссылку на встречу. Оставьте достаточно времени на подготовку материалов и проверку подключения.",
              }))
            : []),
          {
            label: "За 5 минут",
            value: "q1o1",
            description: "Напомнить перед началом",
          },
        ],
      },
    ];
    let revision = 0;
    let timeoutMinutes = 30;
    let enabled = true;
    let online = true;
    let group = "a";
    let peers = "";
    let mode = "ask";
    const writes: Json[] = [];
    function turn(): Json {
      return {
        id: "turn",
        provider: "codex",
        model: "test",
        modelName: "Test",
        status:
          mode === "idle"
            ? "completed"
            : mode === "done"
              ? "running"
              : "waiting",
        permissions:
          mode === "native"
            ? [{ id: "request", tool: "Edit", description: `Edit ${group}` }]
            : [],
        question:
          mode === "done"
            ? null
            : {
                id: mode,
                ...(mode !== "native" && {
                  plugin: { id: plugin, expiresAt: now + 1800000 },
                }),
                questions:
                  mode === "invalid"
                    ? []
                    : mode === "ask"
                      ? fields
                      : fields.slice(0, 1),
              },
      };
    }
    function publish() {
      revision++;
      const providers = {
        items: [
          {
            id: "codex",
            name: "Codex",
            kind: "codex",
            enabled: true,
            available: true,
            bridge: true,
          },
        ],
        turns: { "1": turn() },
      };
      const entry = {
        manifest: {
          api: 1,
          id: plugin,
          title: "Вопросы агента",
          version: "1.0.0",
          slot: "chats.widgets",
          calls: ["providers.answer"],
          methods: ["configure", "dismiss"],
        },
        required: false,
        digest: null,
        revision,
        writer: "mac",
        status: enabled ? "enabled" : "disabled",
      };
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          phoneId: "phone",
          nodes: {
            ...Object.fromEntries(
              Array.from(peers, (hint) => [
                hint,
                {
                  online: true,
                  snapshot: {
                    revision,
                    plugins: { settings: { scope: hint.repeat(64) } },
                  },
                },
              ]),
            ),
            mac: {
              online,
              snapshot: {
                revision,
                plugins: {
                  chats,
                  providers,
                  settings: peers
                    ? null
                    : { scope: group.repeat(64), themes: {} },
                  plugins: { [plugin]: entry },
                  [plugin]: { timeoutMinutes },
                },
              },
            },
          },
        },
      });
    }
    window.addEventListener("question-fixture", (event) => {
      const change = (event as CustomEvent<string>).detail;
      if (change === "offline" || change === "online")
        online = change === "online";
      else if (change === "disable" || change === "enable")
        enabled = change === "enable";
      else if (change === "switch-group") group = group === "a" ? "b" : "a";
      else if (change.startsWith("peers:")) peers = change.slice(6);
      else mode = change;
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
          Ok = {
            messages: [
              {
                id: 1,
                text: "Настрой отображение встреч в календаре",
                role: "user",
                createdAt: now,
                turnId: "turn",
              },
            ],
            hasMore: false,
          };
        } else if (action.action === "details") {
          Ok = turn();
        } else if (
          action.plugin === plugin ||
          ["answer", "respond", "send"].includes(action.action)
        ) {
          writes.push({
            target,
            plugin: action.plugin,
            action: action.action,
            payload: action.payload ?? null,
          });
          document.body.dataset.writes = JSON.stringify(writes);
          if (action.action === "respond") {
            window.__infReceive?.({
              type: "response",
              id,
              result: { Err: "outcome_unknown" },
            });
            return;
          }
          if (action.action === "configure") {
            timeoutMinutes = (action.payload as { timeoutMinutes: number })
              .timeoutMinutes;
            Ok = { timeoutMinutes };
          } else if (longList) {
            // Keep the request pending through a key repeat.
            window.setTimeout(() => {
              mode = "done";
              publish();
              window.__infReceive?.({
                type: "response",
                id,
                result: { Ok: true },
              });
            }, 120);
            return;
          } else {
            mode = "done";
            Ok = true;
          }
          publish();
        }
        window.__infReceive?.({ type: "response", id, result: { Ok } });
      },
    };
  }, longList);
  await page.goto(appOrigin);
  await page
    .locator(".workspace-sidebar")
    .getByText("Календарь", { exact: true })
    .click();
  await page.locator("[data-question-panel]").waitFor();
}

test("a short viewport keeps the selected answer and the submit control above the composer", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 840 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    await openChat(page);
    const panel = page.locator("[data-question-panel]");
    const submit = panel.getByRole("button", { name: "Отправить ответы" });
    const row = panel.getByRole("checkbox", { name: "За час", exact: true });
    const fits = async () => {
      expect(await row.getAttribute("aria-checked")).toBe("true");
      expect(
        await row.evaluate((el) => {
          const label = el.closest("label");
          const bounds = label?.getBoundingClientRect();
          if (!bounds || !label || bounds.height < 44) return false;
          return [bounds.top + 3, bounds.bottom - 3].every((y) =>
            label.contains(
              document.elementFromPoint(bounds.left + bounds.width / 2, y),
            ),
          );
        }),
      ).toBe(true);
      expect(
        await submit.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const field = document.querySelector("[data-chat-field]");
          if (
            !field ||
            bounds.height < 44 ||
            bounds.bottom > field.getBoundingClientRect().top
          )
            return false;
          return [bounds.top + 3, bounds.bottom - 3].every((y) =>
            el.contains(
              document.elementFromPoint(bounds.left + bounds.width / 2, y),
            ),
          );
        }),
      ).toBe(true);
    };
    await page.setViewportSize({ width: 320, height: 568 });
    await panel.getByRole("radio", { name: "Неделя", exact: true }).tap();
    await panel.getByRole("button", { name: "Следующий вопрос" }).tap();
    await row.tap();
    await fits();
    await panel.getByRole("textbox").focus();
    await page.setViewportSize({ width: 320, height: 390 });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page
      .locator("[data-question-actions] button:focus-visible")
      .waitFor();
    expect(await submit.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await fits();
    await submit.press("Enter");
    await panel.waitFor({ state: "detached" });
    expect(
      await page.evaluate(
        () => JSON.parse(document.body.dataset.writes ?? "[]").length,
      ),
    ).toBe(1);
  } finally {
    await browser.close();
  }
}, 18_000);

test("motion and repeated keys keep a long multi-select near the last choice and send once", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 840 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "no-preference",
    });
    page.setDefaultTimeout(4500);
    await openChat(page, true);
    const panel = page.locator("[data-question-panel]");
    const first = panel.getByRole("checkbox", { name: "За час", exact: true });
    const last = panel.getByRole("checkbox", {
      name: "За 5 минут",
      exact: true,
    });
    const note = panel.getByRole("textbox");
    const submit = panel.getByRole("button", { name: "Отправить ответы" });
    const next = panel.getByRole("button", { name: "Следующий вопрос" });
    const previous = panel.getByRole("button", { name: "Предыдущий вопрос" });
    const atEnd = async () => {
      expect(await last.getAttribute("aria-checked")).toBe("true");
      expect(await first.getAttribute("aria-checked")).toBe("true");
      for (const item of [last, submit])
        expect(
          await item.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ),
            );
          }),
        ).toBe(true);
    };
    await page.setViewportSize({ width: 320, height: 568 });
    await panel.getByRole("radio", { name: "Неделя", exact: true }).tap();
    await next.tap();
    await first.tap();
    await last.tap();
    await last.press("Tab");
    await note.fill("Напомнить команде");
    await page.setViewportSize({ width: 320, height: 390 });
    await note.press("Tab");
    await page.keyboard.press("Tab");
    expect(await submit.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await atEnd();
    await previous.tap();
    await next.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    expect(
      await page.evaluate(() => document.body.dataset.writes),
    ).toBeUndefined();
    expect(await note.inputValue()).toBe("Напомнить команде");
    await atEnd();
    await page.setViewportSize({ width: 390, height: 570 });
    await last.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await atEnd();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await panel.waitFor({ state: "detached" });
    const writes = await page.evaluate(() =>
      JSON.parse(document.body.dataset.writes ?? "[]"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0].payload.answers.q1).toEqual({
      selected: ["q1o0", "q1o1"],
      freeText: "Напомнить команде",
    });
  } finally {
    await browser.close();
  }
}, 18_000);

test("questions stay above the composer and keep their own answers across devices and chat switches", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 840 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const change = (detail: string) =>
      page.evaluate((detail) => {
        window.dispatchEvent(new CustomEvent("question-fixture", { detail }));
      }, detail);
    const writes = () =>
      page.evaluate(() => JSON.parse(document.body.dataset.writes ?? "[]"));
    const panel = page.locator("[data-question-panel]");
    const editor = page.locator("[data-chat-composer] textarea");
    const submit = panel.getByRole("button", { name: "Отправить ответы" });
    const dismiss = panel.getByRole("button", { name: "Закрыть без ответа" });
    const fits = () =>
      panel.evaluate((card) => {
        const box = card.parentElement;
        const editor = box?.nextElementSibling;
        if (!box || !editor) return false;
        return (
          box.matches("[data-chat-widgets]") &&
          editor.matches("[data-chat-field]") &&
          box.scrollWidth <= box.clientWidth + 1 &&
          box.getBoundingClientRect().bottom <=
            editor.getBoundingClientRect().top + 1
        );
      });
    await openChat(page);
    await page.getByText("Настрой отображение встреч в календаре").waitFor();
    const week = panel.getByRole("radio", { name: /Неделя/ });
    const note = panel.getByRole("textbox");
    await week.waitFor();
    await editor.fill("Черновик сообщения");
    expect(
      await page
        .getByRole("heading", { name: "Как показывать события?" })
        .count(),
    ).toBe(1);
    expect(await fits()).toBe(true);
    expect(await panel.getByText("Понедельник").count()).toBe(0);
    await week.press("Space");
    await panel.getByText("Понедельник").waitFor();
    await note.fill("С понедельника");
    await panel.getByRole("button", { name: "Следующий вопрос" }).click();
    await panel.getByRole("checkbox", { name: /За час/ }).click();
    await change("offline");
    await panel.locator("fieldset:disabled").waitFor();
    expect(await submit.isDisabled()).toBe(true);
    await change("online");
    await panel.locator("fieldset:enabled").waitFor();
    await page
      .locator(".workspace-sidebar")
      .getByText("Заметки", { exact: true })
      .click();
    await panel.waitFor({ state: "detached" });
    expect(await editor.inputValue()).toBe("");
    await page
      .locator(".workspace-sidebar")
      .getByText("Календарь", { exact: true })
      .click();
    await panel.waitFor();
    expect(await editor.inputValue()).toBe("Черновик сообщения");
    expect(
      await panel
        .getByRole("checkbox", { name: /За час/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await panel.getByRole("button", { name: "Предыдущий вопрос" }).click();
    await week.waitFor();
    expect(await note.inputValue()).toBe("С понедельника");
    await page.setViewportSize({ width: 390, height: 790 });
    expect(await fits()).toBe(true);
    await panel.getByRole("button", { name: "Следующий вопрос" }).click();
    await panel.getByRole("checkbox", { name: /За 5 минут/ }).click();
    expect(await writes()).toEqual([]);
    await submit.click();
    await panel.waitFor({ state: "detached" });
    expect(await editor.inputValue()).toBe("Черновик сообщения");
    const common = { target: "mac", plugin: "providers", action: "answer" };
    const address = { id: "1", turnId: "turn" };
    expect(await writes()).toEqual([
      {
        ...common,
        payload: {
          ...address,
          questionId: "ask",
          answers: {
            q0: { selected: ["q0o0"], freeText: "С понедельника" },
            q1: { selected: ["q1o0", "q1o1"] },
          },
        },
      },
    ]);

    await page.setViewportSize({ width: 320, height: 590 });
    await change("idle");
    await submit.waitFor();
    expect(
      await panel
        .getByRole("heading")
        .evaluate((heading) => heading.scrollWidth <= heading.clientWidth + 1),
    ).toBe(true);
    await panel.getByRole("radio", { name: /Список/ }).click();
    for (const button of [dismiss, submit]) {
      expect(
        await button.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 3),
          );
        }),
      ).toBe(true);
    }
    await panel.getByRole("radio", { name: /Другой вариант/ }).click();
    await note.fill("Только сегодняшние");
    expect(await fits()).toBe(true);
    await submit.click();
    expect((await writes()).at(-1)).toEqual({
      ...common,
      payload: {
        ...address,
        questionId: "idle",
        answers: {
          q0: { selected: [], freeText: "Только сегодняшние" },
        },
      },
    });
    await change("invalid");
    await panel.getByRole("alert").waitFor();
    await dismiss.click();
    expect((await writes()).at(-1)).toEqual({
      target: "mac",
      plugin: "ask-user-question",
      action: "dismiss",
      payload: { ...address, questionId: "invalid" },
    });
    await change("another");
    await dismiss.click();
    await panel.waitFor({ state: "detached" });
    expect((await writes()).at(-1).payload.questionId).toBe("another");
    await change("ask");
    await week.waitFor();
    await change("disable");
    await panel.waitFor({ state: "detached" });
    await change("native");
    await week.waitFor();
    expect(await dismiss.count()).toBe(0);
    await page.setViewportSize({ width: 1100, height: 800 });
    await note.fill("Unsent answer");
    const sidebar = page.locator(".workspace-sidebar");
    await sidebar.getByText("Заметки", { exact: true }).click();
    await panel.waitFor({ state: "detached" });
    await sidebar.getByText("Календарь", { exact: true }).click();
    expect(await note.inputValue()).toBe("Unsent answer");
    const decision = page.getByRole("group", { name: /Разрешить действие/ });
    const deny = decision.getByRole("button", { name: "Отклонить" });
    await deny.click();
    await decision.getByRole("alert").waitFor();
    await change("switch-group");
    await decision.getByText("Edit b").waitFor();
    expect(await note.inputValue()).toBe("");
    expect(await deny.isEnabled()).toBe(true);
    await note.fill("Second answer");
    await change("done");
    await panel.waitFor({ state: "detached" });
    await change("native");
    expect(await note.inputValue()).toBe("");
    await change("switch-group");
    await decision.getByRole("alert").waitFor();
    expect(await writes()).toHaveLength(5);
    expect((await writes()).at(-1).action).toBe("respond");
    // A legacy owner has no group hint. Reordering the same peers keeps
    // pending input and decisions, but changing a conflicting hint must not.
    await change("peers:ac");
    await note.fill("Only in the first network");
    await deny.click();
    await decision.getByRole("alert").waitFor();
    await change("peers:ca");
    expect(await note.inputValue()).toBe("Only in the first network");
    await decision.getByRole("alert").waitFor();
    await change("peers:bc");
    expect(await note.inputValue()).toBe("");
    expect(await deny.isEnabled()).toBe(true);
    await change("peers:ac");
    await decision.getByRole("alert").waitFor();
    await change("peers:");
    await change("enable");
    await page.evaluate(() => {
      location.hash = "/settings/ask-user-question/questions";
    });
    await page.getByText("Сколько ждать ответа", { exact: true }).waitFor();
    const select = page.getByRole("combobox", { name: "mac" });
    await select.click();
    await page.getByRole("option", { name: "4 часа", exact: true }).click();
    expect((await writes()).at(-1)).toEqual({
      target: "mac",
      plugin: "ask-user-question",
      action: "configure",
      payload: { timeoutMinutes: 240 },
    });
    expect(await writes()).toHaveLength(7);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
