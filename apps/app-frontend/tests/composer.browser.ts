import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { type Browser, chromium, type Locator } from "playwright-core";
import agents from "../../../packages/ui/src/beui/lib/agents.ru.json";
import browserCopy from "../../../plugins/browser/locales/ru.json";
import editorCopy from "../../../plugins/chat-composer/locales/ru.json";
import activity from "../../../plugins/chat-renderer/locales/activity.ru.json";
import copy from "../../../plugins/composer-predictions/locales/ru.json";
import access from "../../../plugins/computer-use/locales/ru.json";
import math from "../../../plugins/latex/locales/ru.json";
import voice from "../../../plugins/voice/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import {
  hasDesktop,
  predictions,
  reply,
} from "./fixtures/composer-predictions";

async function groupFixture(browser: Browser, scopedOwner: boolean) {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "groups")
    .replace(localeMarker, "en");
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  await page.addInitScript((scopedOwner) => {
    let group = "a";
    let peer = "";
    let order = "";
    const writes: string[] = [];
    const projects = [{ id: "shared", name: "Shared project" }];
    const created: {
      id: string;
      title: string;
      projectId: string;
      updatedAt: number;
      messageCount: number;
    }[] = [];
    const now = Date.now();
    const agent = {
      id: "codex",
      name: "Codex",
      kind: "codex",
      available: true,
      enabled: true,
      bridge: true,
    };
    function publish() {
      // All wire values other than the group, including revision, match.
      const plugins = {
        settings: { scope: group.repeat(64), themes: {} },
        projects,
        chats: [
          ...created,
          {
            id: "1",
            title: "Conversation",
            updatedAt: now,
            messageCount: 0,
          },
        ],
        providers: { items: [agent], turns: {} },
      };
      const packet = {
        type: "view" as const,
        view: {
          local: null,
          phoneId: "phone",
          nodes: {
            mac: {
              online: true,
              snapshot: {
                revision: 1,
                plugins: scopedOwner ? plugins : { ...plugins, settings: {} },
              },
            },
            peer: {
              online: true,
              snapshot: {
                revision: 1,
                plugins: {
                  settings: { scope: (peer || group).repeat(64) },
                },
              },
            },
            studio: {
              online: true,
              snapshot: {
                revision: 1,
                plugins: {
                  ...plugins,
                  chats: plugins.chats.map((chat) => ({
                    ...chat,
                    title: "Other node",
                  })),
                },
              },
            },
          },
        },
      };
      const { view } = packet;
      const nodes = order
        ? Object.fromEntries(Object.entries(view.nodes).reverse())
        : view.nodes;
      window.__infReceive?.({ ...packet, view: { ...view, nodes } });
    }
    window.addEventListener("change-group", (event) => {
      [group, peer = "", order = ""] = (
        event as CustomEvent<string>
      ).detail.split(":");
      publish();
    });
    window.addEventListener("created", () => {
      created.push({
        id: "late",
        title: "Created on Mac",
        projectId: "shared",
        updatedAt: now,
        messageCount: 0,
      });
      publish();
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { id, action } = message;
        const reply = (Ok: Json) =>
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        if (action.plugin === "projects" && action.action === "list")
          return reply(
            projects.map((row) => ({ ...row, path: "/work/shared" })),
          );
        if (["create", "upload", "send"].includes(action.action)) {
          writes.push(`${group}.${message.target}.${action.action}`);
          document.body.dataset.writes = JSON.stringify(writes);
        }
        if (action.action === "create") {
          document.body.dataset.create = JSON.stringify(action.payload);
          const first = writes.length === 1;
          if (first) {
            window.addEventListener("release", () => reply({ id: "late" }), {
              once: true,
            });
            return;
          }
          return reply({ id: "normal" });
        }
        if (action.action === "models")
          return reply([
            message.target === "studio"
              ? { id: "remote", name: "Model studio" }
              : { id: "shared", name: `Model ${group}` },
          ]);
        if (action.action === "upload") {
          document.body.dataset.upload = group;
          window.addEventListener("release", () => reply({ offset: 4 }), {
            once: true,
          });
          return;
        }
        if (action.action === "send") {
          document.body.dataset.sent = JSON.stringify({
            group,
            target: message.target,
            payload: action.payload,
          });
          const { text } = action.payload as { text: string };
          if (message.target === "studio") {
            window.addEventListener("release", () => reply({ id: 1, text }), {
              once: true,
            });
            return;
          }
          return reply({ id: 1, text });
        }
        return reply(null);
      },
    };
  }, scopedOwner);
  await page.goto(appOrigin);
  const change = (group: string) =>
    page.evaluate(async (detail) => {
      window.dispatchEvent(new CustomEvent("change-group", { detail }));
      await new Promise(requestAnimationFrame);
      const pane = document.querySelector("[data-chat-composer]");
      return {
        text: pane?.querySelector("textarea")?.value,
        rendered: pane?.innerHTML,
        rename:
          document.querySelector('[data-slot="dialog-content"] input') !== null,
      };
    }, group);
  const composer = page.locator("[data-chat-composer]");
  const text = composer.locator("textarea");
  const picker = composer.getByRole("button", { name: /^Choose model/ });
  const rich = composer.locator(".ProseMirror");
  const choose = async (group: string) => {
    await picker.tap();
    await page
      .getByRole("button", { name: `Model ${group}`, exact: true })
      .tap();
    expect(await picker.getAttribute("aria-label")).toContain(`Model ${group}`);
  };
  return { page, errors, composer, text, rich, picker, change, choose };
}

test.each([true, false])(
  "a phone isolates drafts, input and models across groups (owner publishes scope %s)",
  async (scopedOwner) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const { page, errors, composer, text, rich, picker, change, choose } =
        await groupFixture(browser, scopedOwner);
      await text.fill("First new draft");
      await choose("a");
      await change("b");
      expect(await text.inputValue()).toBe("");
      expect(await picker.getAttribute("aria-label")).not.toContain("Model a");
      await choose("b");
      await change("a");
      expect(await text.inputValue()).toBe("First new draft");
      expect(await picker.getAttribute("aria-label")).toContain("Model a");
      await change("a:c");
      expect(await text.inputValue()).toBe(
        scopedOwner ? "First new draft" : "",
      );
      if (!scopedOwner)
        expect(await picker.getAttribute("aria-label")).not.toContain(
          "Model a",
        );
      await change("a");
      expect(await text.inputValue()).toBe("First new draft");
      await page.locator(".workspace-sidebar").getByText("Conversation").tap();
      const rename = page
        .locator("header")
        .getByRole("button", { name: "Rename chat" });
      const title = page.locator('[data-slot="dialog-content"] input');
      await rename.tap();
      await title.fill("Group A only");
      expect((await change("b")).rename).toBe(false);
      await rename.tap();
      expect(await title.inputValue()).toBe("Conversation");
      expect((await change("a")).rename).toBe(false);
      if (!scopedOwner) {
        await change("a:c");
        await rename.tap();
        await title.fill("Only in this network");
        expect((await change("c:a")).rename).toBe(true);
        expect(await title.inputValue()).toBe("Only in this network");
        expect((await change("b:c")).rename).toBe(false);
        await change("a");
      }
      await text.fill("Original");
      await choose("a");
      await composer.locator("input[multiple]").setInputFiles({
        name: "note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("test"),
      });
      await rich.waitFor();
      const firstB = await change("b");
      expect(firstB.text).toBe("");
      expect(firstB.rendered).not.toContain("Original");
      expect(firstB.rendered).not.toContain("note.txt");
      expect(await text.inputValue()).toBe("");
      expect(await composer.locator("[data-prompt-token]").count()).toBe(0);
      await choose("b");
      await text.fill("Independent");
      const previous = await text.elementHandle();
      await text.dispatchEvent("compositionstart");
      const firstA = await change("a");
      expect(firstA.text).toBeUndefined();
      expect(firstA.rendered).not.toContain("Independent");
      expect(await previous?.evaluate((input) => input.isConnected)).toBe(
        false,
      );
      await rich.waitFor();
      await previous?.evaluate((input) =>
        input.dispatchEvent(
          new CompositionEvent("compositionend", { data: "late" }),
        ),
      );
      expect(await rich.innerText()).toContain("Original");
      expect(await rich.innerText()).not.toContain("Independent");
      expect(await composer.locator("[data-prompt-token]").count()).toBe(1);
      expect(await picker.getAttribute("aria-label")).toContain("Model a");
      await composer.locator('button[type="submit"]').tap();
      await page
        .locator('body[data-upload="a"]')
        .waitFor({ state: "attached" });
      await change("b");
      await text.waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("release")));
      expect(await text.inputValue()).toBe("Independent");
      expect(await picker.getAttribute("aria-label")).toContain("Model b");
      await change("a");
      await rich.waitFor();
      expect(await rich.innerText()).toContain("Original");
      expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
      const sidebar = page.locator(".workspace-sidebar");
      const remote = sidebar.getByText("Other node");
      // The field remounts on navigation, but the history inset must not
      // collapse between two edits. Observe even changes within one frame.
      await composer.evaluate((node) => {
        const pane = node.parentElement;
        if (!pane?.style.getPropertyValue("--composer-height"))
          throw Error("Missing composer inset");
        const observer = new MutationObserver((records) => {
          if (
            records.some(
              (record) => !record.oldValue?.includes("--composer-height"),
            )
          )
            pane.dataset.lostInset = "true";
        });
        observer.observe(pane, {
          attributes: true,
          attributeFilter: ["style"],
          attributeOldValue: true,
        });
      });
      await remote.tap();
      expect(await text.inputValue()).toBe("");
      await choose("studio");
      await text.fill("Remote message");
      await sidebar.getByText("Conversation").tap();
      expect(await rich.innerText()).toContain("Original");
      await remote.tap();
      expect(await text.inputValue()).toBe("Remote message");
      expect(await page.locator("[data-lost-inset]").count()).toBe(0);
      await text.evaluate((field: HTMLTextAreaElement) => {
        field.setSelectionRange(field.value.length, field.value.length);
      });
      await text.press("Enter");
      expect(await text.inputValue()).toBe("Remote message\n");
      await text.press("Control+Enter");
      const receipt = await page
        .locator("body[data-sent]")
        .getAttribute("data-sent");
      expect(JSON.parse(receipt ?? "null")).toMatchObject({
        group: "a",
        target: "studio",
        payload: { id: "1", model: "remote", text: "Remote message\n" },
      });
      await change("b");
      expect(await text.inputValue()).toBe("");
      await text.fill("Own remote draft");
      if (scopedOwner) await change("a");
      await page.evaluate(() => window.dispatchEvent(new Event("release")));
      await page.evaluate(() => new Promise(requestAnimationFrame));
      if (!scopedOwner) {
        expect(await text.inputValue()).toBe("Own remote draft");
        await change("a");
      }
      expect(await text.inputValue()).toBe("");
      await change("b");
      expect(await text.inputValue()).toBe("Own remote draft");
      expect(
        JSON.parse(
          (await page.locator("body").getAttribute("data-writes")) ?? "null",
        ),
      ).toEqual(["a.mac.upload", "a.studio.send"]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test.each(["create", "upload"])(
  "a new chat follows the selected owner's group during a pending %s",
  async (pending) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const { page, errors, composer, text, rich, change, choose } =
        await groupFixture(browser, false);
      const signal = (event: string) =>
        page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
      await text.waitFor();
      await change("a:c");
      const computer = composer.getByRole("combobox", { name: /^Computer/ });
      await computer.tap();
      await page.getByRole("option", { name: "studio", exact: true }).tap();
      const project = composer.getByRole("button", {
        name: /^Choose a project/,
      });
      await project.tap();
      await page.getByRole("menuitemradio", { name: /Shared project/ }).tap();
      await choose("studio");
      await text.fill("Draft for A");
      await composer.locator("input[multiple]").setInputFiles({
        name: "studio.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("test"),
      });
      await rich.waitFor();
      const original = async () => {
        expect(await computer.getAttribute("aria-label")).toContain("studio");
        expect(await project.getAttribute("aria-label")).toContain(
          "Shared project",
        );
        expect(await rich.innerText()).toContain("Draft for A");
        expect(
          await composer
            .getByRole("button", { name: "Remove studio.txt" })
            .count(),
        ).toBe(1);
      };

      // A reordered snapshot is the same network. Swapping the two scopes
      // changes the chosen owner's group without changing the legacy fallback.
      await change("a:c:reverse");
      await original();
      const other = await change("c:a");
      expect(other.text).toBe("");
      expect(other.rendered).not.toContain("studio.txt");
      expect(await computer.getAttribute("aria-label")).toContain("studio");
      expect(await project.getAttribute("aria-label")).toContain("No project");
      await text.fill("Draft for C");
      await change("a:c");
      await original();
      await composer.locator('button[type="submit"]').tap();
      await page.locator("body[data-create]").waitFor({ state: "attached" });
      if (pending === "upload") {
        await signal("created");
        await signal("release");
        await page.locator("body[data-upload]").waitFor({ state: "attached" });
      }
      const changed = await change("c:a");
      expect(changed.rendered).not.toContain("studio.txt");
      expect(changed.rendered).not.toContain("Draft for A");
      await signal("release");
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await text.inputValue()).toBe(
        pending === "create" ? "Draft for C" : "",
      );
      expect(
        JSON.parse(
          (await page.locator("body").getAttribute("data-writes")) ?? "null",
        ),
      ).toEqual(
        pending === "create"
          ? ["a.studio.create"]
          : ["a.studio.create", "a.studio.upload"],
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test.each([false, true])(
  "a new chat keeps its group across a delayed create (return before reply %s)",
  async (returnFirst) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const { page, errors, composer, text, rich, picker, change, choose } =
        await groupFixture(browser, false);
      const project = composer.getByRole("button", {
        name: /^Choose a project/,
      });
      const packet = async (name: string) =>
        JSON.parse(
          (await page.locator("body").getAttribute(`data-${name}`)) ?? "null",
        );
      const attach = async (name: string) => {
        await composer.locator("input[multiple]").setInputFiles({
          name,
          mimeType: "text/plain",
          buffer: Buffer.from("test"),
        });
        await rich.waitFor();
      };
      const signal = (name: string) =>
        page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
      await project.tap();
      await page.getByRole("menuitemradio", { name: /Shared project/ }).tap();
      await text.fill("Original");
      await choose("a");
      await attach("first.txt");
      const b = await change("b");
      expect(b.rendered).not.toContain("first.txt");
      expect(b.rendered).not.toContain("Shared project");
      expect(b.rendered).not.toContain("Model a");
      expect(b.text).toBe("");
      expect(await project.getAttribute("aria-label")).toContain("No project");
      await choose("b");
      await text.fill("Independent");
      await attach("second.txt");
      await change("a");
      expect(await rich.innerText()).toContain("Original");
      expect(
        await composer
          .getByRole("button", { name: "Remove first.txt" })
          .count(),
      ).toBe(1);
      expect(await project.getAttribute("aria-label")).toContain(
        "Shared project",
      );
      expect(await picker.getAttribute("aria-label")).toContain("Model a");
      await composer.locator('button[type="submit"]').tap();
      await page.locator("body[data-create]").waitFor({ state: "attached" });
      expect(await packet("create")).toMatchObject({
        projectId: "shared",
        title: "Original",
      });
      await change("b");
      const checkB = async () => {
        expect(await rich.innerText()).toContain("Independent");
        expect(
          await composer
            .getByRole("button", { name: "Remove second.txt" })
            .count(),
        ).toBe(1);
        expect(await project.getAttribute("aria-label")).toContain(
          "No project",
        );
        expect(await picker.getAttribute("aria-label")).toContain("Model b");
      };
      await checkB();
      const sidebar = page.locator(".workspace-sidebar");
      const created = sidebar.getByText("Created on Mac", { exact: true });
      if (returnFirst) {
        await change("a");
        // A live snapshot can precede the reply. Do not overwrite an edit
        // made in the newly listed chat while the old request was pending.
        await signal("created");
        await created.tap();
        await text.fill("Newer edit");
      }
      await signal("release");
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await packet("writes")).toEqual(["a.mac.create"]);
      if (returnFirst) {
        expect(await text.inputValue()).toBe("Newer edit");
      } else {
        await checkB();
        await change("a");
        await signal("created");
        await created.tap();
        expect(await rich.innerText()).toContain("Original");
        expect(
          await composer
            .getByRole("button", { name: "Remove first.txt" })
            .count(),
        ).toBe(1);
      }
      await sidebar
        .getByRole("button", { name: "New chat", exact: true })
        .tap();
      if (returnFirst) {
        expect(await rich.innerText()).toContain("Original");
        await composer.getByRole("button", { name: "Remove first.txt" }).tap();
      }
      await text.fill("Normal submission");
      await composer.locator('button[type="submit"]').tap();
      await page.locator("body[data-sent]").waitFor({ state: "attached" });
      expect(await packet("sent")).toMatchObject({
        group: "a",
        target: "mac",
        payload: { id: "normal", text: "Normal submission", model: "shared" },
      });
      expect(await packet("writes")).toEqual([
        "a.mac.create",
        "a.mac.create",
        "a.mac.send",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test.each([false, true])(
  "project files and agent skills in the packaged composer (touch %s)",
  async (touch) => {
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "suggestions")
      .replace(localeMarker, "ru");
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: touch
          ? { width: 390, height: 780 }
          : { width: 1180, height: 800 },
        deviceScaleFactor: 2,
        isMobile: touch,
        hasTouch: touch,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) =>
        route.request().url() === appOrigin
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.addInitScript(() => {
        const project = { id: "atlas", name: "Atlas" };
        const agent = {
          id: "codex",
          name: "Codex",
          kind: "codex",
          enabled: true,
          available: true,
          bridge: true,
        };
        const model = {
          id: "test",
          name: "Codex",
          default: true,
          efforts: [],
          serviceTiers: [],
        };
        localStorage.setItem(
          "inf.codes.providers.studio.default",
          JSON.stringify({
            provider: agent.id,
            model: model.id,
            modelName: model.name,
          }),
        );
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") {
              const plugins = {
                chats: [],
                projects: [project],
                providers: { items: [agent], turns: {} },
              };
              window.__infReceive?.({
                type: "view",
                view: {
                  local: null,
                  nodes: {
                    studio: {
                      online: true,
                      snapshot: { revision: 1, plugins },
                    },
                  },
                },
              });
            }
            if (message.type !== "dispatch") return;
            const { id, action, target } = message;
            if (target !== "studio") throw Error("Wrong target");
            const reply = (Ok: Json) =>
              window.__infReceive?.({ type: "response", id, result: { Ok } });
            const payload = action.payload as {
              projectId: string;
              query: string;
              path: string;
              id: string;
              data: string;
              text: string;
              attachments: string[];
            };
            switch (action.action) {
              case "models":
                return reply([model]);
              case "list":
                return reply([{ ...project, path: "/work/atlas" }]);
              case "search":
                if (payload.projectId !== "atlas") throw Error("Wrong project");
                if (payload.query === "slow") {
                  document.body.dataset.slow = "true";
                  window.addEventListener(
                    "release",
                    () => reply({ paths: ["stale.md"] }),
                    { once: true },
                  );
                  return;
                }
                if (payload.query === "long")
                  return reply({
                    paths: [`src/${"long-name-".repeat(20)}.ts`],
                  });
                return reply({
                  paths: [
                    "src/layout/header.tsx",
                    "src/navigation/header.tsx",
                    "tests/header.test.tsx",
                  ],
                  truncated: false,
                });
              case "file":
                if (!payload.path.startsWith("src/")) throw Error("Wrong file");
                document.body.dataset.path = payload.path;
                return reply({
                  size: 4,
                  version: "a".repeat(64),
                  data: btoa("test"),
                });
              case "skills":
                if (payload.id !== agent.id || payload.projectId !== project.id)
                  throw Error("Wrong agent");
                return reply({
                  supported: true,
                  multiple: true,
                  skills: [
                    {
                      name: "review",
                      description: "Review code for errors",
                    },
                    {
                      name: "accessibility",
                      description: "Review interface accessibility",
                    },
                    {
                      name: "design-system",
                      description: "Project components and styles",
                    },
                  ],
                });
              case "create":
                return reply({ id: "created" });
              case "upload":
                document.body.dataset.upload = payload.data;
                return reply({ offset: 4 });
              case "send":
                document.body.dataset.sent = JSON.stringify(payload);
                return reply({
                  id: 1,
                  text: payload.text,
                  attachments: [
                    {
                      id: payload.attachments[0],
                      name: "header.tsx",
                      size: 4,
                      mimeType: "text/plain",
                    },
                  ],
                });
              default:
                return reply(null);
            }
          },
        };
      });
      await page.goto(appOrigin);
      const composer = page.locator("[data-chat-composer]");
      const input = composer.locator("textarea");
      const option = (name: string) =>
        composer.getByRole("option", { name, exact: false });
      await input.waitFor();
      const height = () => input.evaluate((field) => field.clientHeight);
      const single = await height();
      await input.fill("First\nSecond\n");
      const multiline = await height();
      expect(multiline).toBeGreaterThan(single * 2);
      await page.evaluate(() => {
        window.addEventListener("error", (event) => {
          if (event.message.includes("ResizeObserver loop"))
            document.body.dataset.loop = event.message;
        });
        location.hash = "/settings";
      });
      await input.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await input.waitFor();
      expect(await input.inputValue()).toBe("First\nSecond\n");
      expect(await height()).toBe(multiline);
      await input.fill("Long line ".repeat(120));
      expect(
        await input.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(true);
      await input.fill("");
      expect(await height()).toBe(single);
      expect(await page.locator("body").getAttribute("data-loop")).toBeNull();
      await composer.getByRole("button", { name: /Выбрать проект/ }).click();
      await page.getByRole("menuitemradio", { name: /Atlas/ }).click();
      await page
        .getByRole("menuitemradio", { name: /Atlas/ })
        .waitFor({ state: "hidden" });
      await composer
        .getByRole("button", { name: /Выбрать проект.*Atlas/ })
        .waitFor();
      await input.click();
      await input.fill("hi@example.test $5");
      expect(await composer.getByRole("listbox").count()).toBe(0);
      await input.dispatchEvent("compositionstart");
      await input.fill("@head");
      await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      expect(await composer.getByRole("listbox").count()).toBe(0);
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      await input.dispatchEvent("compositionend");
      await input.fill("@slow");
      await page.locator("body[data-slow]").waitFor({ state: "attached" });
      await input.press("Enter");
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      await input.press("Escape");
      await composer.getByRole("listbox").waitFor({ state: "hidden" });
      await input.fill("Проверь @head");
      await option("src/navigation").waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("release")));
      expect(await option("stale.md").count()).toBe(0);
      await input.press("ArrowDown");
      if (touch) await option("src/navigation").tap();
      else await input.press("Tab");
      const rich = composer.locator(".ProseMirror");
      await rich.waitFor();
      expect(await page.locator("body").getAttribute("data-path")).toBe(
        "src/navigation/header.tsx",
      );
      await page.keyboard.insertText(" с помощью $");
      await option("$review").waitFor();
      if (touch) await option("$review").tap();
      else await page.keyboard.press("Enter");
      await composer.getByRole("listbox").waitFor({ state: "hidden" });
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      const tokens = rich.locator("[data-prompt-token]");
      expect(await tokens.allTextContents()).toEqual(["#1 header.tsx"]);
      await page.keyboard.insertText("@head");
      await option("src/layout").click();
      await composer
        .getByRole("button", { name: "Убрать src/layout/header.tsx" })
        .waitFor();
      expect(await tokens.allTextContents()).toEqual([
        "#1 src/navigation/header.tsx",
        "#2 src/layout/header.tsx",
      ]);
      await page.keyboard.insertText("@long");
      await option("long-name").click();
      const long = composer.getByRole("button", {
        name: /Убрать src\/long-name/,
      });
      await long.waitFor();
      expect(
        await rich.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await long.click();
      await composer
        .getByRole("button", { name: "Убрать src/layout/header.tsx" })
        .click();
      expect(await tokens.allTextContents()).toEqual(["#1 header.tsx"]);
      await composer.locator('button[type="submit"]').click();
      await page.locator("body[data-sent]").waitFor({ state: "attached" });
      const sent = JSON.parse(
        (await page.locator("body").getAttribute("data-sent")) ?? "{}",
      );
      expect(sent.text).toBe("Проверь [File #1] с помощью $review ");
      expect(sent.skills).toEqual([
        { name: "review", start: sent.text.indexOf("$") },
      ]);
      expect(await page.locator("body").getAttribute("data-upload")).toBe(
        btoa("test"),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test.each([false, true])(
  "an accepted prediction is the owner's editable draft from the first frame (touch %s)",
  async (touch) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: touch
          ? { width: 320, height: 640 }
          : { width: 1240, height: 800 },
        hasTouch: touch,
        isMobile: touch,
        reducedMotion: "reduce",
      });
      const { input, hint, feed, calls, errors } = await predictions(
        page,
        touch || !hasDesktop,
        false,
      );
      const a = "a".repeat(64);
      const b = "b".repeat(64);
      const c = "c".repeat(64);
      const switchTo = (scope: string) =>
        page.evaluate((scope) => {
          window.dispatchEvent(
            new CustomEvent("fixture-state", { detail: { scope } }),
          );
          return new Promise((resolve) =>
            requestAnimationFrame(() => {
              resolve(
                document.querySelector<HTMLTextAreaElement>(
                  "[data-chat-composer] textarea",
                )?.value,
              );
            }),
          );
        }, scope);
      await feed({ scope: b });
      await input.fill("Group B");
      await feed({ scope: a, enabled: true, peers: [b, c] });
      await hint.waitFor();
      await input.press("Tab");
      expect(await input.inputValue()).toBe(reply);
      expect(await switchTo(b)).toBe("Group B");
      const append = async (value: string) => {
        await input.focus();
        await input.evaluate((el: HTMLTextAreaElement) =>
          el.setSelectionRange(el.value.length, el.value.length),
        );
        await page.keyboard.insertText(value);
      };
      await append("!");
      expect(await switchTo(a)).toBe(reply);
      await append("?");
      expect(await switchTo(b)).toBe("Group B!");
      expect(await switchTo(a)).toBe(`${reply}?`);
      await page.waitForTimeout(510);
      expect((await calls()).map((call) => call.action)).toEqual([
        "ensure",
        "dismiss",
      ]);
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  15000,
);

test.each(hasDesktop ? [false, true] : [true])(
  "wide replies scroll through the floating editor without losing the reading line (mobile %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const size = { width: mobile ? 390 : 1280, height: 760 };
      const page = await browser.newPage({
        viewport: size,
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      const table = [
        "A paragraph before the table. ".repeat(20),
        "",
        `| Row | ${"LongColumnName | ".repeat(10)}`,
        `| --- | ${"--- | ".repeat(10)}`,
        ...Array.from(
          { length: 60 },
          (_, i) => `| Line${i} | ${"123 | ".repeat(10)}`,
        ),
        "",
        "Last line",
      ].join("\n");
      const { input, feed, errors } = await predictions(
        page,
        mobile,
        false,
        table,
      );
      const viewport = page.locator(".chat-viewport");
      const row = viewport.locator("tbody tr").nth(26);
      const jump = page.getByRole("button", {
        name: agents.messageScroller.jumpToLatest,
      });
      const settle = () =>
        page.evaluate(async () => {
          await document.fonts.ready;
          for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
        });
      const read = async () => {
        await settle();
        return row.evaluate((el) => {
          const box = el.closest(".chat-viewport");
          const table = el.closest("table")?.parentElement;
          if (!box || !table) throw Error("Missing table or chat");
          return {
            y: el.getBoundingClientRect().top,
            x: table.scrollLeft,
            gap: box.scrollHeight - box.clientHeight - box.scrollTop,
          };
        });
      };
      await row.waitFor();
      await settle();
      await row.evaluate((el) => {
        const box = el.closest(".chat-viewport");
        if (!box) throw Error("Missing viewport");
        box.scrollTop +=
          el.getBoundingClientRect().top -
          box.getBoundingClientRect().top -
          100;
      });
      await jump.waitFor();
      const origin = await read();
      const cell = row.locator("td").first();
      // Modified wheel gestures belong to the browser or operating system.
      expect(
        await cell.evaluate((el) =>
          [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }].every(
            (modifier) =>
              el.dispatchEvent(
                new WheelEvent("wheel", {
                  ...modifier,
                  bubbles: true,
                  cancelable: true,
                  deltaX: 4,
                  deltaY: 36,
                }),
              ),
          ),
        ),
      ).toBe(true);
      const lineWheel = (deltaY: number) =>
        cell.evaluate((el, dy) => {
          const wrap = el.closest("table")?.parentElement;
          if (!wrap) throw Error("Missing table scroller");
          el.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              deltaMode: WheelEvent.DOM_DELTA_LINE,
              deltaX: 0.25,
              deltaY: dy,
            }),
          );
          return Number.parseFloat(getComputedStyle(wrap).lineHeight);
        }, deltaY);
      const height = await lineWheel(2);
      expect((await read()).y).toBe(origin.y - 2 * height);
      await lineWheel(-2);
      expect((await read()).y).toBe(origin.y);
      await cell.hover();
      await page.mouse.wheel(4, 36);
      expect(await read()).toMatchObject({ y: origin.y - 36, x: 0 });
      await page.mouse.wheel(48, 3);
      expect(await read()).toMatchObject({ y: origin.y - 36, x: 48 });
      await page.mouse.wheel(0, -36);
      expect(await read()).toMatchObject({ y: origin.y, x: 48 });

      // The mask excludes hidden actions, but the uncovered margins on
      // either side of the floating editor still belong to the viewport.
      const { left, right, y } = await viewport.evaluate((el) => {
        const field = document.querySelector("[data-chat-field] form");
        if (!field) throw Error("Missing composer form");
        const box = el.getBoundingClientRect();
        const form = field.getBoundingClientRect();
        return {
          left: (box.left + form.left) / 2,
          right: (box.right + form.right) / 2,
          y: (form.top + form.bottom) / 2,
        };
      });
      await page.mouse.move(left, y);
      await page.mouse.wheel(0, 48);
      expect((await read()).y).toBe(origin.y - 48);
      await page.mouse.move(right, y);
      await page.mouse.wheel(0, -48);
      expect((await read()).y).toBe(origin.y);
      await jump.hover();
      await page.mouse.wheel(0, -18);
      expect((await read()).y).toBe(origin.y + 18);
      await page.mouse.wheel(0, 18);
      expect((await read()).y).toBe(origin.y);

      await input.fill("One\nTwo\nThree\nFour\nFive");
      await feed({ review: true });
      await page.locator("[data-chat-widgets] fieldset").waitFor();
      expect((await read()).y).toBe(origin.y);
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      expect(
        await viewport.evaluate((el) => {
          const style = getComputedStyle(el);
          const widgets = document.querySelector("[data-chat-widgets]");
          const composer = document.querySelector("[data-chat-composer]");
          if (!widgets || !composer) return false;
          const bottom = el.getBoundingClientRect().bottom;
          return (
            style.maskImage.includes("linear-gradient") &&
            Math.abs(bottom - composer.getBoundingClientRect().bottom) < 1 &&
            Math.abs(
              bottom -
                composer.getBoundingClientRect().top -
                Number.parseFloat(style.scrollPaddingBottom),
            ) < 1
          );
        }),
      ).toBe(true);
      await feed({ review: false });
      await input.fill("");
      await row
        .locator("td")
        .first()
        .evaluate((el) => document.getSelection()?.selectAllChildren(el));
      await page.setViewportSize({ ...size, width: mobile ? 320 : 940 });
      expect((await read()).y).toBe(origin.y);
      await page.setViewportSize(size);
      expect((await read()).y).toBe(origin.y);
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toBe("Line26");
      await feed({
        turn: "next",
        savedTurn: "first",
        status: "running",
        output: "Streaming",
      });
      await viewport.getByText("Streaming", { exact: true }).waitFor();
      expect((await read()).y).toBe(origin.y);

      // On return the saved offset inside the table is larger than the
      // initial estimated height of all rows, including the live response.
      const select = async (name: string) => {
        if (mobile)
          await page
            .getByRole("button", { name: workbench.open, exact: true })
            .tap();
        await page
          .getByText(name, { exact: true })
          .filter({ visible: true })
          .first()
          .click();
      };
      await select("Agenda");
      await viewport.getByText("Streaming", { exact: true }).waitFor({
        state: "hidden",
      });
      await select("Invitations");
      await viewport.getByText("Streaming", { exact: true }).waitFor();
      expect((await read()).y).toBe(origin.y);

      await input.focus();
      if (mobile) await jump.tap();
      else await jump.click();
      const remaining = async () => {
        await settle();
        return viewport.evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
        );
      };
      expect(await remaining()).toBe(0);
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      await feed({ output: `Streaming\n\n${"More text. ".repeat(100)}` });
      expect(await remaining()).toBe(0);
      await viewport.evaluate((el) => {
        el.scrollTop -= 80;
      });
      expect(await remaining()).toBe(80);
      // Enlarging the pane can clamp the range without opting into live output.
      const tall = { ...size, height: size.height + 200 };
      await page.setViewportSize(tall);
      expect(await remaining()).toBe(0);
      expect(await jump.isVisible()).toBe(true);
      await page.setViewportSize(size);
      expect(await remaining()).toBe(80);
      await page.setViewportSize(tall);
      expect(await remaining()).toBe(0);
      await page.mouse.wheel(0, -1);
      expect(await remaining()).toBe(1);
      await page.setViewportSize(size);
      expect(await remaining()).toBe(201);
      await jump.press("Enter");
      expect(await remaining()).toBe(0);
      expect(
        await viewport.evaluate((el) => document.activeElement === el),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test("the faded part of a table scrolls without activating hidden links", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const table = [
      "| Reference |",
      "| --- |",
      ...Array.from(
        { length: 60 },
        (_, i) => `| [Line ${i}](https://example.invalid/${i}) |`,
      ),
    ].join("\n");
    const { composer, errors } = await predictions(page, true, false, table);
    const viewport = page.locator(".chat-viewport");
    const links = viewport.locator("tbody a");
    const link = links.nth(26);
    const edge = await composer.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    await link.evaluate((el, y) => {
      const box = el.closest(".chat-viewport");
      if (!box) throw Error("Missing viewport");
      const rect = el.getBoundingClientRect();
      box.scrollTop += rect.top + rect.height / 2 - y;
    }, edge - 12);
    await page
      .getByRole("button", { name: agents.messageScroller.jumpToLatest })
      .waitFor();
    const atLink = () =>
      link.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {
          x,
          y,
          scrolls: hit === el.closest(".chat-viewport"),
          clickable: el.contains(hit),
          focused: el === document.activeElement,
        };
      });
    const hidden = await atLink();
    expect(Math.abs(hidden.y - (edge - 12))).toBeLessThanOrEqual(0.5);
    expect(hidden.scrolls).toBe(true);
    expect(hidden.clickable).toBe(false);
    await page.mouse.move(hidden.x, hidden.y);
    for (const delta of [48, -48]) {
      const top = await viewport.evaluate((el) => el.scrollTop);
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(
        (y) => document.querySelector(".chat-viewport")?.scrollTop === y,
        top + delta,
      );
    }
    await links.nth(25).focus();
    await page.keyboard.press("Tab");
    const focused = await atLink();
    expect(focused.focused).toBe(true);
    expect(focused.clickable).toBe(true);
    expect(focused.y).toBeLessThan(edge - 40);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("the permission shield, token details and destination stay usable in a narrow chat", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const { composer, input, feed, errors } = await predictions(
      page,
      true,
      false,
    );
    await feed({
      permissionModes: ["accept-edits", "auto", "full"],
      context: { used: 123456, limit: 400000 },
    });
    const form = composer.locator("form");
    const shield = form.locator("[data-permission]");
    const meter = form.locator("[data-prompt-controls] [data-context-meter]");
    const ring = meter.getByRole("button");
    const destination = composer.locator("[data-chat-destination]");
    await ring.waitFor();
    expect(await ring.innerText()).toBe("");
    const label = await ring.getAttribute("aria-label");
    expect(label).toContain("31%");
    expect(label?.replaceAll(/\s/g, "")).toContain("123456из400000");
    expect(await shield.getAttribute("aria-label")).toContain(
      editorCopy.access["accept-edits"].title,
    );
    await shield.tap();
    await page.getByRole("menuitemradio", { name: /Полный доступ/ }).tap();
    expect(await shield.getAttribute("aria-description")).toBe(
      editorCopy.access.full.detail,
    );
    expect(await shield.innerText()).toContain(editorCopy.access.full.short);
    await input.fill("One\nTwo\nThree\nFour\nFive");
    await feed({ context: { used: 399999, limit: 400000 }, review: true });
    await page.setViewportSize({ width: 320, height: 390 });
    await page.locator("[data-chat-widgets] fieldset").waitFor();
    await page.waitForFunction(() => {
      const field = document.querySelector<HTMLTextAreaElement>(
        "[data-chat-field] textarea",
      );
      return (
        field &&
        field === document.activeElement &&
        field.selectionStart === field.value.length &&
        field.scrollHeight - field.clientHeight - field.scrollTop <= 4
      );
    });
    expect(await ring.getAttribute("aria-description")).toBe(
      agents.contextMeter.danger,
    );
    expect(await ring.innerText()).toBe("!");
    await ring.tap();
    const free = meter.getByText(agents.contextMeter.free, { exact: true });
    await free.waitFor();
    expect(
      await free.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      }),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await feed({ context: { used: 123456 } });
    await meter.getByRole("button", { name: /Токены контекста/ }).tap();
    await page
      .getByRole("dialog")
      .getByText(/123.456/)
      .waitFor();
    await page.keyboard.press("Escape");
    expect(await ring.getAttribute("aria-label")).not.toContain("%");
    expect(
      await destination.getByText("Atlas", { exact: true }).isVisible(),
    ).toBe(true);
    expect(
      await composer.evaluate((el) => {
        const form = el.querySelector("form");
        const footer = el.querySelector("[data-chat-destination]");
        if (!form || !footer) return false;
        const buttons = Array.from(
          form.querySelectorAll("[data-prompt-toolbar] button"),
        );
        return (
          buttons[1]?.hasAttribute("data-permission") &&
          footer.getBoundingClientRect().top >=
            form.getBoundingClientRect().bottom &&
          footer.getBoundingClientRect().bottom <= innerHeight &&
          buttons.every((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(x + width / 2, y + height / 2),
            );
          })
        );
      }),
    ).toBe(true);
    expect(await input.inputValue()).toBe("One\nTwo\nThree\nFour\nFive");
    // A missing cancellation result must not push the stop button or
    // its explanation past the edge of a narrow keyboard viewport.
    await feed({ turn: "new", status: "running", output: "Streaming" });
    const stop = form.getByRole("button", { name: editorCopy.stop });
    await stop.tap();
    const notice = composer.getByText(editorCopy.uncertain, { exact: true });
    await notice.waitFor();
    expect(await stop.isDisabled()).toBe(true);
    expect(
      await notice.evaluate((el) => {
        const area = el.closest("[data-chat-widgets]")?.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return (
          area &&
          rect.top >= area.top &&
          rect.bottom <= area.bottom &&
          el.scrollWidth <= el.clientWidth
        );
      }),
    ).toBe(true);
    expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    expect(await input.inputValue()).toBe("One\nTwo\nThree\nFour\nFive");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("only an owner reconnect retires pending predictions and model discovery", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 800 },
      reducedMotion: "reduce",
    });
    const { input, hint, feed, calls, release, errors } = await predictions(
      page,
      !hasDesktop,
    );
    const peers = ["b".repeat(64), "c".repeat(64)];
    await feed({ peers, hold: true, result: "Old connection" });
    await page.locator("body[data-calls]").waitFor({ state: "attached" });
    await feed(
      { online: false },
      { online: true, hold: false, result: "Current connection" },
    );
    await release();
    await hint.getByText("Current connection", { exact: true }).waitFor();
    const previous = await hint.elementHandle();
    await feed(
      { peerOffline: true },
      { peerOffline: false, peers: [...peers].reverse() },
    );
    await page.waitForTimeout(540);
    expect(await previous?.evaluate((el) => el.isConnected)).toBe(true);
    expect((await calls()).map((call) => call.action)).toEqual([
      "ensure",
      "cancel",
      "ensure",
    ]);
    await input.fill("My draft");
    await feed({ online: false }, { online: true });
    await page.waitForTimeout(520);
    expect(await input.inputValue()).toBe("My draft");
    expect(await calls()).toHaveLength(3);

    await page.evaluate(() => {
      location.hash = "/settings/composer-predictions/predictions";
    });
    const provider = page.getByRole("combobox", { name: copy.provider });
    const model = page.getByRole("combobox", { name: copy.separate });
    await feed({ holdModels: true });
    await provider.click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await model.waitFor();
    await feed({ online: false }, { online: true, holdModels: false });
    await release();
    await model.waitFor({ state: "hidden" });
    expect(await provider.innerText()).toContain(copy.current);
    expect((await calls()).at(-1)?.action).toBe("models");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test.each([390, 470])(
  "a long Computer Use review takes precedence over a prediction at 320 by %i",
  async (height) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: { width: 320, height: 844 },
        hasTouch: true,
        isMobile: true,
        reducedMotion: "reduce",
      });
      const { input, hint, calls, errors } = await predictions(page, true);
      await hint.waitFor();
      await input.focus();
      await page.setViewportSize({ width: 320, height });
      await hint.waitFor();
      // The owner can publish a review just before React retires the hint.
      expect(
        await input.evaluate((element) => {
          window.dispatchEvent(
            new CustomEvent("fixture-state", { detail: { review: true } }),
          );
          const event = new KeyboardEvent("keydown", {
            key: "Tab",
            bubbles: true,
            cancelable: true,
          });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ).toBe(false);
      const inspect = page.getByRole("button", {
        name: access.inspect,
        exact: true,
      });
      await inspect.waitFor();
      expect(await hint.count()).toBe(0);
      await input.press("Tab");
      await input.press("ArrowRight");
      expect(await input.inputValue()).toBe("");
      const box = await input.boundingBox();
      const request = await inspect.boundingBox();
      expect(
        box &&
          request &&
          request.y + request.height <= box.y &&
          box.y + box.height <= height,
      ).toBe(true);
      await inspect.tap();
      const dialog = page.getByRole("dialog", { name: access.action.type });
      expect(
        await dialog.getByText("abcdef", { exact: false }).textContent(),
      ).toBe("abcdef ".repeat(70));
      const reject = dialog.getByRole("button", {
        name: access.reject,
        exact: true,
      });
      await reject.tap();
      expect(
        JSON.parse(
          (await page.locator("body").getAttribute("data-decision")) ?? "null",
        ),
      ).toMatchObject({ ticket: "one", allow: false });
      expect(await input.inputValue()).toBe("");
      expect((await calls()).map((c) => c.action)).toEqual(["ensure"]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  15000,
);

test("prediction settings and dismissed replies stay with their device group across late responses", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 720 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const { hint, input, feed, calls, release, errors } = await predictions(
      page,
      true,
    );
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const settings = () =>
      page.evaluate(() => {
        location.hash = "/settings/composer-predictions/predictions";
      });
    const chat = () =>
      page.evaluate(() => {
        location.hash = "/";
      });
    const provider = page.getByRole("combobox", { name: copy.provider });
    const model = page.getByRole("combobox", { name: copy.separate });
    const limit = page.getByRole("spinbutton", { name: copy.limit });
    const save = page.getByRole("button", { name: copy.save });
    const option = (name: string) =>
      page.getByRole("option", { name, exact: true });
    const chooseProvider = async () => {
      await provider.tap();
      await option("Codex").tap();
    };
    await settings();
    await provider.waitFor();
    await feed({ holdModels: true });
    await chooseProvider();
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("models"),
    );
    await feed({ scope: b, holdModels: false, holdSettings: true });
    await model.waitFor({ state: "hidden" });
    await chooseProvider();
    await release();
    await model.tap();
    await option("Other group").waitFor();
    expect(await option("Small").count()).toBe(0);
    await option("Other group").tap();
    await limit.fill("8000");
    await save.tap();
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("configure"),
    );
    await feed({ scope: a, holdSettings: false });
    await model.waitFor({ state: "hidden" });
    await release();
    expect(await limit.inputValue()).toBe("48000");
    expect(await provider.innerText()).toContain(copy.current);
    await chooseProvider();
    await model.tap();
    await option("Small").waitFor();
    expect(await option("Other group").count()).toBe(0);
    await option("Small").tap();
    await save.tap();
    await save.waitFor({ state: "hidden" });
    expect(
      (await calls())
        .filter((e) => e.action === "configure")
        .map((e) => e.payload),
    ).toMatchObject([
      {
        scope: b,
        contextCharacters: 8000,
        selection: { provider: "codex", model: "other" },
      },
      {
        scope: a,
        contextCharacters: 48000,
        selection: { provider: "codex", model: "small" },
      },
    ]);

    await chat();
    await hint.waitFor();
    expect(await hint.innerText()).toContain(reply);
    await input.press("Escape");
    await hint.waitFor({ state: "hidden" });
    await feed({ scope: b, result: "Second group only" });
    await hint.waitFor();
    expect(await hint.innerText()).toContain("Second group only");
    await feed({ scope: a, result: reply });
    await hint.waitFor({ state: "hidden" });
    await page.waitForTimeout(540);
    expect(await hint.count()).toBe(0);
    expect(await input.inputValue()).toBe("");
    await feed({ scope: b, result: "Second group only" });
    await hint.waitFor();
    await settings();
    await model.waitFor();
    expect(await limit.inputValue()).toBe("8000");
    expect(await model.innerText()).toContain("other");
    const savedCalls = (await calls()).length;
    await model.tap();
    await option("Other group").waitFor();
    expect(await option("Small").count()).toBe(0);
    await page.keyboard.press("Escape");
    await option("Other group").waitFor({ state: "hidden" });
    expect(
      (await calls()).slice(savedCalls).map((entry) => entry.action),
    ).toEqual(["models"]);
    await page.getByRole("switch", { name: copy.enable }).tap();
    await page
      .getByRole("switch", { name: copy.enable, checked: false })
      .waitFor();
    const before = (await calls()).length;
    await chat();
    await feed({ turn: "next", change: 5 });
    await page.waitForTimeout(570);
    expect(await hint.count()).toBe(0);
    expect(await calls()).toHaveLength(before);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test("prediction requests follow the foreground editor and each tab cancels its own interest", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const mobile = await browser.newPage({
      viewport: { width: 390, height: 780 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const phone = await predictions(mobile, true, false);
    await mobile.evaluate(() => {
      location.hash = "/settings/composer-predictions/predictions";
    });
    await mobile.getByRole("switch", { name: copy.enable }).waitFor();
    await phone.feed({ enabled: true, hold: true });
    await mobile.waitForTimeout(500);
    expect(await phone.calls()).toEqual([]);
    const visibility = (hidden: boolean) =>
      mobile.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          value,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await visibility(true);
    await mobile.evaluate(() => {
      location.hash = "/";
    });
    await phone.input.waitFor();
    await mobile.waitForTimeout(510);
    expect(await phone.calls()).toEqual([]);
    await visibility(false);
    await mobile.locator("body[data-calls]").waitFor({ state: "attached" });
    const computer = await browser.newPage({
      viewport: { width: 1180, height: 800 },
      reducedMotion: "reduce",
    });
    const desktop = await predictions(computer, !hasDesktop);
    await desktop.feed({ generating: true });
    await computer.locator("body[data-calls]").waitFor({ state: "attached" });
    const phoneRequest = (await phone.calls())[0].payload as Record<
      string,
      string
    >;
    const desktopRequest = (await desktop.calls())[0].payload as Record<
      string,
      string
    >;
    expect(phoneRequest.id).toBe(desktopRequest.id);
    expect(phoneRequest.requestId).not.toBe(desktopRequest.requestId);
    await mobile.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide")),
    );
    expect((await phone.calls()).at(-1)).toMatchObject({
      action: "cancel",
      payload: { id: "source", requestId: phoneRequest.requestId },
    });
    await mobile.close();
    expect(await desktop.hint.count()).toBe(0);
    await desktop.feed({
      generating: false,
      change: 1,
      changedGeneration: `${desktopRequest.scope}-first`,
    });
    await desktop.hint.waitFor();
    expect(await desktop.input.inputValue()).toBe("");
    expect((await desktop.calls()).map((e) => e.action)).toEqual([
      "ensure",
      "show",
    ]);
    const previous = await desktop.hint.elementHandle();
    await desktop.feed({ change: 2, changedGeneration: "another-chat" });
    await computer.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    expect(await previous?.evaluate((el) => el.isConnected)).toBe(true);
    expect((await desktop.calls()).map((e) => e.action)).toEqual([
      "ensure",
      "show",
    ]);
    await desktop.feed({ change: 4, changedGeneration: "another-chat" });
    await computer.waitForFunction(
      () => JSON.parse(document.body.dataset.calls ?? "[]").length === 3,
    );
    await desktop.hint.waitFor();
    expect((await desktop.calls()).map((e) => e.action)).toEqual([
      "ensure",
      "show",
      "show",
    ]);
    await computer.mouse.wheel(0, 200);
    await desktop.input.click();
    expect(await desktop.input.inputValue()).toBe("");
    await computer
      .getByRole("button", { name: copy.dismiss, exact: true })
      .click();
    await desktop.hint.waitFor({ state: "hidden" });
    expect((await desktop.calls()).at(-1)?.action).toBe("dismiss");
    expect(await computer.locator("body[data-sent]").count()).toBe(0);
    expect([...phone.errors, ...desktop.errors]).toEqual([]);
  } finally {
    await browser.close();
  }
}, 18000);

test("prediction trusts only the phone's selected owner and yields to a formula quote", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 720 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const { hint, input, feed, calls, errors } = await predictions(page, true);
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const c = "c".repeat(64);
    await feed({ legacy: true, peers: [a, c] });
    await input.fill("Unverified group");
    await feed({ peers: [c, a] });
    expect(await input.inputValue()).toBe("Unverified group");
    await feed({ peers: [b, c] });
    expect(await input.inputValue()).toBe("");
    await page.waitForTimeout(540);
    await feed({ peers: [a] });
    await page.waitForTimeout(540);
    expect(await calls()).toEqual([]);
    await page.evaluate(() => {
      location.hash = "/settings/composer-predictions/predictions";
    });
    await page
      .getByText(copy.update.split("{{")[0], { exact: false })
      .waitFor();
    expect(await page.getByRole("switch", { name: copy.enable }).count()).toBe(
      0,
    );
    await feed({ legacy: false, peers: [b, c] });
    await page.getByRole("switch", { name: copy.enable }).waitFor();
    await page.evaluate(() => {
      location.hash = "/";
    });
    await hint.waitFor();
    await feed({ peers: [c, b] });
    await page.waitForTimeout(540);
    expect(await calls()).toMatchObject([
      { action: "ensure", payload: { scope: a, turnId: "first" } },
    ]);

    await page.getByRole("button", { name: math.select }).first().tap();
    const quote = page.getByRole("button", { name: math.quote, exact: true });
    await quote.waitFor();
    await input.dispatchEvent("keydown", { key: "Tab" });
    expect(await input.inputValue()).toBe("");
    await quote.tap();
    await hint.waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("> \\(x+1\\)\n\n");
    await feed({ turn: "new", change: 1 });
    await page.waitForTimeout(540);
    expect(await calls()).toHaveLength(1);
    expect(await page.locator("body[data-sent]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("a focused formula quote cannot insert an old prediction after navigation", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 800 },
      reducedMotion: "reduce",
    });
    const { hint, input, feed, errors, calls } = await predictions(
      page,
      !hasDesktop,
    );
    const quote = page.getByRole("button", { name: math.quote, exact: true });
    const select = page.getByRole("button", { name: math.select }).first();
    const focusQuote = async () => {
      await hint.waitFor();
      await select.click();
      await quote.focus();
      expect(await quote.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
    };
    await focusQuote();
    await page
      .getByText("Agenda", { exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await quote.waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("");
    await page
      .getByText("Invitations", { exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await focusQuote();
    await feed({ scope: "b".repeat(64), result: "Other group" });
    await quote.waitFor({ state: "hidden" });
    await page.keyboard.press("Enter");
    expect(await input.inputValue()).toBe("");
    await focusQuote();
    await page.keyboard.press("Enter");
    expect(await input.inputValue()).toBe("> \\(x+1\\)\n\n");
    expect(await hint.count()).toBe(0);
    await feed({ scope: "a".repeat(64), result: reply });
    await focusQuote();
    await quote.press("Enter");
    expect(await input.inputValue()).toBe("> \\(x+1\\)\n\n");
    expect(
      (await calls()).every(
        (call) =>
          call.action === "ensure" &&
          (call.payload as { id: string }).id === "source",
      ),
    ).toBe(true);
    expect(await page.locator("body[data-sent]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("prediction does no work behind the expanded desktop browser", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      reducedMotion: "reduce",
    });
    const { hint, input, calls, feed, release, errors } = await predictions(
      page,
      !hasDesktop,
      false,
    );
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button(browserCopy.open).click();
    if (hasDesktop) {
      await page.getByLabel(browserCopy.address).fill("3000");
      await button(browserCopy.go).click();
      await page
        .frameLocator('iframe[src="http://localhost:3000/"]')
        .getByText("Local preview")
        .click();
    }
    await button(browserCopy.expand).click();
    await input.waitFor({ state: "hidden" });
    await feed({ enabled: true });
    await page.waitForTimeout(540);
    await feed({ turn: "behind-panel", change: 1 });
    await page.waitForTimeout(540);
    expect(await calls()).toEqual([]);

    await feed({ hold: true, result: "Stale suggestion" });
    await button(browserCopy.restore).click();
    await input.waitFor();
    await page.locator("body[data-calls]").waitFor({ state: "attached" });
    await button(browserCopy.expand).click();
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("cancel"),
    );
    await release();
    await feed({ online: false, hold: false });
    await feed({ online: true, turn: "restored", change: 2, result: reply });
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(540);
    expect((await calls()).map((e) => e.action)).toEqual(["ensure", "cancel"]);
    expect(await hint.count()).toBe(0);
    await button(browserCopy.restore).click();
    await hint.waitFor();
    expect(await hint.innerText()).toContain(reply);
    await button(browserCopy.collapse).click();
    await page.waitForTimeout(540);
    expect((await calls()).map((e) => e.action)).toEqual([
      "ensure",
      "cancel",
      "ensure",
    ]);
    expect(await input.inputValue()).toBe("");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("prediction yields to IME, annotation, voice, file drag, ProseMirror and skill choices", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 800 },
      reducedMotion: "reduce",
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          async getUserMedia() {
            await new Promise((resolve) =>
              window.addEventListener("fixture-release", resolve, {
                once: true,
              }),
            );
            return {
              getTracks: () => [
                { readyState: "live", enabled: true, muted: false, stop() {} },
              ],
            };
          },
        },
      });
      Object.defineProperty(window, "AudioContext", { value: undefined });
      Object.defineProperty(window, "MediaRecorder", {
        value: class {
          static isTypeSupported() {
            return true;
          }
          state = "inactive";
          mimeType = "audio/webm";
          onstop?: () => void;
          ondataavailable?: (event: { data: Blob }) => void;
          start() {
            this.state = "recording";
            window.addEventListener(
              "fixture-release",
              () => {
                for (const chunk of ["t", "e"]) {
                  this.ondataavailable?.({
                    data: new Blob([chunk], { type: this.mimeType }),
                  });
                }
              },
              { once: true },
            );
          }
          stop() {
            this.state = "inactive";
            this.ondataavailable?.({
              data: new Blob(["st"], { type: this.mimeType }),
            });
            queueMicrotask(() => this.onstop?.());
          }
        },
      });
    });
    const { composer, input, hint, calls, release, errors } = await predictions(
      page,
      !hasDesktop,
    );
    await hint.waitFor();
    await input.focus();
    await input.dispatchEvent("compositionstart");
    await hint.waitFor({ state: "hidden" });
    await input.dispatchEvent("keydown", { key: "Tab", isComposing: true });
    await input.dispatchEvent("compositionend");
    await hint.waitFor();
    await page
      .getByText("Two draft invitations.", { exact: true })
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      });
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(
      false,
    );
    await input.dispatchEvent("keydown", { key: "ArrowRight" });
    expect(await input.inputValue()).toBe("");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.getByRole("button", { name: "test.png", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: activity.annotations.start })
      .click();
    expect(await hint.count()).toBe(0);
    await dialog
      .locator("img")
      .click({ position: { x: 5, y: 5 }, force: true });
    const note = dialog.locator("textarea");
    await note.fill("Note");
    await note.press("ArrowRight");
    expect(await input.inputValue()).toBe("");
    await note.press("Escape");
    await page.keyboard.press("Escape");
    if (await dialog.isVisible()) await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await hint.waitFor();
    const voiceButton = (label: string) =>
      composer.getByRole("button", { name: new RegExp(label.split("{{")[0]) });
    await voiceButton(voice.start).click();
    for (const label of [voice.requesting, voice.preparing]) {
      await composer
        .getByText(label, { exact: true })
        .first()
        .waitFor({ state: "attached" });
      expect(await hint.count()).toBe(0);
      await input.dispatchEvent("keydown", { key: "ArrowRight" });
      expect(await input.inputValue()).toBe("");
      await release();
    }
    await voiceButton(voice.stop).waitFor();
    expect(await hint.count()).toBe(0);
    await voiceButton(voice.stop).click();
    await composer
      .getByText(voice.transcribing, { exact: true })
      .first()
      .waitFor({ state: "attached" });
    await page
      .locator("body[data-transcribing]")
      .waitFor({ state: "attached" });
    expect(await hint.count()).toBe(0);
    await release();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>(
          "[data-chat-composer] textarea",
        )?.value === "From voice",
    );
    expect(await hint.count()).toBe(0);
    await input.fill("");
    await hint.waitFor();
    await input.evaluate((el) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(
        new File(["test"], "demo.txt", { type: "text/plain" }),
      );
      el.dispatchEvent(
        new DragEvent("dragenter", {
          dataTransfer,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await hint.waitFor({ state: "hidden" });
    await input.press("ArrowRight");
    expect(await input.inputValue()).toBe("");
    await page.evaluate(() => window.dispatchEvent(new Event("dragend")));
    await hint.waitFor();
    await input.fill("@head");
    const option = (name: string) => composer.getByRole("option", { name });
    await option("src/header.tsx").waitFor();
    await input.press("Tab");
    const rich = composer.locator(".ProseMirror");
    await rich.waitFor();
    await page.keyboard.insertText(" $");
    await option("$review").waitFor();
    await page.keyboard.press("Tab");
    await composer.getByRole("listbox").waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowRight");
    expect(await rich.innerText()).toContain("$review");
    expect(await rich.innerText()).not.toContain(reply);
    expect(await rich.locator("[data-prompt-token]").count()).toBe(1);
    expect(await hint.count()).toBe(0);
    expect((await calls()).some((e) => e.action === "dismiss")).toBe(false);
    expect(await page.locator("body[data-sent]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test.each(hasDesktop ? [false, true] : [true])(
  "prediction model discovery recovers without choosing or replacing a model (mobile %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 951, height: 669 }
          : { width: 1280, height: 800 },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      const { calls, feed, release, errors } = await predictions(
        page,
        mobile,
        false,
      );
      await page.evaluate((touch) => {
        if (touch)
          window.__infReceive?.({
            type: "bar",
            placement: {
              edge: "right",
              inset: 84,
              offset: 24,
              width: 48,
              top: 118,
              bottom: 34,
            },
          });
        location.hash = "/settings/composer-predictions/predictions";
      }, mobile);
      const provider = page.getByRole("combobox", { name: copy.provider });
      const picker = page.getByRole("combobox", { name: copy.separate });
      const refresh = page.getByRole("button", { name: copy.refresh });
      const save = page.getByRole("button", { name: copy.save });
      const choose = async (target: Locator) => {
        if (mobile) await target.tap();
        else await target.click();
      };
      const first = { id: "gpt-5.4-mini", name: "GPT-5.4 Mini" };
      const second = { id: "gpt-5.5", name: "GPT-5.5" };
      await feed({ catalog: "error" });
      await choose(page.getByRole("switch", { name: copy.enable }));
      await choose(provider);
      await choose(page.getByRole("option", { name: "Codex", exact: true }));
      await page.getByText(copy.loadFailed).waitFor();
      expect(await picker.innerText()).toBe(copy.choose);
      expect(await save.isDisabled()).toBe(true);
      expect(await page.getByText(copy.unavailable).count()).toBe(0);
      await feed({ catalog: [] });
      await choose(refresh);
      await page.getByText(copy.noModels).waitFor();
      expect(await save.isDisabled()).toBe(true);
      await feed({ catalog: [first, second], holdModels: true });
      await choose(picker);
      await picker.getByText(copy.loading).waitFor();
      await release();
      await choose(page.getByRole("option", { name: first.name }));
      await picker.getByText(first.id).waitFor();
      await feed({ catalog: "error", holdModels: false });
      await choose(refresh);
      await page.getByText(copy.loadFailed).waitFor();
      expect(await picker.innerText()).toBe(first.id);
      expect(await save.isDisabled()).toBe(true);
      await feed({ catalog: [first, second] });
      await choose(refresh);
      await page
        .getByRole("button", { name: copy.save, disabled: false })
        .waitFor();
      await choose(picker);
      await choose(page.getByRole("option", { name: second.name }));
      await picker.getByText(second.id).waitFor();
      await choose(save);
      await save.waitFor({ state: "hidden" });
      await feed(
        { catalog: null, modelCount: 100, online: false },
        { online: true },
      );
      await picker.getByText(second.id).waitFor();
      expect((await calls()).at(-1)).toMatchObject({
        action: "configure",
        payload: { selection: { provider: "codex", model: second.id } },
      });
      await choose(refresh);
      await page.getByText(copy.unavailable).waitFor();
      expect(await picker.innerText()).toBe(second.id);
      await choose(picker);
      const option = page.getByRole("option", { name: "Model 2", exact: true });
      if (mobile) {
        await option.waitFor();
        const point = await option.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const rail = document.querySelector(".workspace-rail");
          const x = box.right - 12;
          const y = box.top + box.height / 2;
          return {
            x,
            y,
            hit: el.contains(document.elementFromPoint(x, y)),
            clear: !!rail && box.right <= rail.getBoundingClientRect().left,
          };
        });
        expect(point.clear).toBe(true);
        expect(point.hit).toBe(true);
        await page.touchscreen.tap(point.x, point.y);
      } else await option.click();
      await picker.getByText("variant-2").waitFor();
      await choose(save);
      await save.waitFor({ state: "hidden" });
      expect(
        (await calls()).filter((call) => call.action === "configure"),
      ).toMatchObject([
        { payload: { selection: null } },
        { payload: { selection: { provider: "codex", model: second.id } } },
        { payload: { selection: { provider: "codex", model: "variant-2" } } },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

test("prediction catalogs stay with the selected provider, computer and group", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const { calls, feed, release, errors } = await predictions(
      page,
      true,
      false,
    );
    await page.evaluate(() => {
      location.hash = "/settings/composer-predictions/predictions";
    });
    const provider = page.getByRole("combobox", { name: copy.provider });
    const picker = page.getByRole("combobox", { name: copy.separate });
    const save = page.getByRole("button", { name: copy.save });
    const select = async (name: string) => {
      await provider.tap();
      await page.getByRole("option", { name, exact: true }).tap();
    };
    await feed({ holdModels: true });
    await select("Codex");
    await page.getByRole("switch", { name: copy.enable }).tap();
    await picker.getByText(copy.loading).waitFor();
    await feed({
      holdModels: false,
      catalog: [{ id: "claude-test", name: "Claude Test" }],
    });
    await select("Claude (API)");
    await release();
    await picker.tap();
    await page.getByRole("option", { name: "Claude Test" }).tap();
    await feed({ peers: ["c".repeat(64)] }, { peerOffline: true });
    await picker.getByText("claude-test").waitFor();
    await save.tap();
    await save.waitFor({ state: "hidden" });
    await feed({ holdModels: true, catalog: null });
    await select("Codex");
    await picker.getByText(copy.loading).waitFor();
    await feed({ node: "laptop", enabled: true, holdModels: false });
    await release();
    await provider.getByText(copy.current).waitFor();
    await feed({ holdModels: true });
    await select("Codex");
    await picker.getByText(copy.loading).waitFor();
    await feed({ scope: "b".repeat(64), enabled: true, holdModels: false });
    await release();
    await provider.getByText(copy.current).waitFor();
    await select("Codex");
    await picker.tap();
    await page.getByRole("option", { name: "Other group" }).tap();
    await save.tap();
    await save.waitFor({ state: "hidden" });
    await feed({ node: "studio", scope: "a".repeat(64) });
    await picker.getByText("claude-test").waitFor();
    expect(
      (await calls()).filter((call) => call.action === "configure"),
    ).toMatchObject([
      {
        payload: {
          scope: "a".repeat(64),
          selection: { provider: "claude-code", model: "claude-test" },
        },
      },
      {
        payload: {
          scope: "b".repeat(64),
          selection: { provider: "codex", model: "other" },
        },
      },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test.each(hasDesktop ? [false, true] : [true])(
  "prediction model picker keeps 100 options reachable with a small DOM (mobile %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 320, height: 640 }
          : { width: 1280, height: 800 },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      const { calls, feed, errors } = await predictions(page, mobile, false);
      await feed({ modelCount: 100 });
      await page.evaluate(() => {
        location.hash = "/settings/composer-predictions/predictions";
      });
      await page.getByRole("combobox", { name: copy.provider }).click();
      await page.getByRole("option", { name: "Codex", exact: true }).click();
      await page.getByRole("switch", { name: copy.enable }).click();
      const picker = page.getByRole("combobox", { name: copy.separate });
      const list = page.getByRole("listbox");
      await picker.press("Enter");
      await list.waitFor();
      expect(await list.getByRole("option").count()).toBeLessThan(30);
      expect(
        await list.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      if (mobile) {
        const cdp = await page.context().newCDPSession(page);
        const box = await list.boundingBox();
        if (!box) throw Error("Missing model menu");
        const x = box.x + box.width / 2;
        const y = box.y + box.height * 0.8;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
        for (const n of [1, 2, 3, 4]) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: y - box.height * 0.15 * n }],
          });
        }
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await page.waitForFunction(
          (element) => element.scrollTop > 60,
          await list.elementHandle(),
        );
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        await picker.tap();
        await list.waitFor();
      }
      await page.locator('[data-slot="select-content"]:focus-within').waitFor();
      await page.keyboard.press("End");
      await list.locator('[aria-posinset="100"]:focus').waitFor();
      await page.keyboard.press("ArrowUp");
      await list.locator('[aria-posinset="99"]:focus').waitFor();
      await page.keyboard.press("Home");
      await list.locator('[aria-posinset="1"]:focus').waitFor();
      const width = await list.evaluate((el) => el.clientWidth);
      await page.keyboard.press("e");
      await list.locator('[aria-posinset="51"]:focus').waitFor();
      expect(await list.evaluate((el) => el.scrollWidth)).toBe(width);
      // Reopen inside the prefix timeout. The previous search must not turn
      // the new query into "ez", even if the popup stayed mounted.
      await page.keyboard.press("Escape");
      await picker.and(page.locator(":focus")).waitFor();
      await picker.press("Enter");
      await list.locator('[role="option"]:focus').waitFor();
      await page.keyboard.press("z");
      await list.locator('[aria-posinset="100"]:focus').waitFor();
      await page.keyboard.press("Home");
      await list.locator('[aria-posinset="1"]:focus').waitFor();
      await page.keyboard.press("End");
      await list.locator('[aria-posinset="100"]:focus').waitFor();
      await page.keyboard.press("Enter");
      await list.waitFor({ state: "hidden" });
      expect(await picker.innerText()).toContain("variant-100");
      await picker.press("e");
      expect(await picker.innerText()).toContain("variant-51");
      await page.getByRole("spinbutton", { name: copy.limit }).focus();
      await picker.press("z");
      expect(await picker.innerText()).toContain("variant-100");
      await page.getByRole("button", { name: copy.save }).click();
      await page
        .getByRole("button", { name: copy.save })
        .waitFor({ state: "hidden" });
      expect(await calls()).toMatchObject([
        { action: "models", payload: { provider: "codex" } },
        {
          action: "configure",
          payload: {
            enabled: true,
            selection: { provider: "codex", model: "variant-100" },
          },
        },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  15000,
);

test("prediction settings require opt-in and an explicit available model", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const { hint, calls, errors } = await predictions(page, true, false);
    await page.waitForTimeout(540);
    expect(await calls()).toEqual([]);
    await page.evaluate(() => {
      location.hash = "/settings/composer-predictions/predictions";
    });
    const toggle = page.getByRole("switch", { name: copy.enable });
    const limit = page.getByRole("spinbutton", { name: copy.limit });
    const select = async (label: string, value: string) => {
      await page.getByRole("combobox", { name: label }).tap();
      await page.getByRole("option", { name: value, exact: true }).tap();
    };
    await toggle.waitFor();
    expect(await toggle.isChecked()).toBe(false);
    expect(await calls()).toEqual([]);
    await limit.fill("3999");
    expect(await toggle.isDisabled()).toBe(true);
    await limit.fill("120001");
    expect(await toggle.isDisabled()).toBe(true);
    await limit.fill("4000");
    await select(copy.provider, "Claude (API)");
    expect(await calls()).toEqual([]);
    await page.getByText(copy.before).waitFor();
    await toggle.tap();
    await page
      .getByRole("switch", { name: copy.enable, checked: true })
      .waitFor();
    await page.getByText(copy.confirm).waitFor();
    await page.getByText(copy.authClaude).waitFor();
    const save = page.getByRole("button", { name: copy.save });
    expect(await save.isDisabled()).toBe(true);
    await select(copy.provider, "Codex");
    expect(await save.isDisabled()).toBe(true);
    await select(copy.separate, "Small");
    expect(
      await page
        .getByRole("main")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await save.tap();
    await save.waitFor({ state: "hidden" });
    expect(await calls()).toMatchObject([
      { action: "models", payload: { provider: "claude-code" } },
      { action: "models", payload: { provider: "codex" } },
      {
        action: "configure",
        payload: {
          enabled: true,
          contextCharacters: 4000,
          selection: { provider: "codex", model: "small" },
        },
      },
    ]);
    await limit.fill("120000");
    await save.tap();
    await save.waitFor({ state: "hidden" });
    expect((await calls()).slice(-2)).toMatchObject([
      { action: "models", payload: { provider: "codex" } },
      {
        action: "configure",
        payload: {
          enabled: true,
          contextCharacters: 120000,
          selection: { provider: "codex", model: "small" },
        },
      },
    ]);
    await toggle.tap();
    await page
      .getByRole("switch", { name: copy.enable, checked: false })
      .waitFor();
    await select(copy.provider, copy.current);
    await toggle.tap();
    await page
      .getByRole("switch", { name: copy.enable, checked: true })
      .waitFor();
    expect((await calls()).at(-1)).toMatchObject({
      action: "configure",
      payload: { enabled: true, selection: null },
    });
    await page.evaluate(() => {
      location.hash = "/";
    });
    await hint.waitFor();
    expect((await calls()).at(-1)).toMatchObject({
      action: "ensure",
      payload: { revision: 5 },
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);

test("prediction ignores late replies while typing, after a group change and during pending interactions", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 800 },
      reducedMotion: "reduce",
    });
    const { input, hint, feed, calls, release, errors } = await predictions(
      page,
      !hasDesktop,
    );
    await feed({ hold: true, result: "Older group" });
    await page.locator("body[data-calls]").waitFor({ state: "attached" });
    await feed({ scope: "b".repeat(64), hold: false, result: "Current group" });
    await hint.waitFor();
    await release();
    expect(await hint.innerText()).toContain("Current group");
    expect((await calls()).map((e) => e.action)).toEqual([
      "ensure",
      "cancel",
      "ensure",
    ]);
    await feed({
      turn: "late",
      hold: true,
      result: "This must not replace typing",
    });
    await hint.waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("late"),
    );
    await input.fill("Already typed");
    await release();
    await input.press("ArrowRight");
    expect(await input.inputValue()).toBe("Already typed");
    expect(await hint.count()).toBe(0);
    expect((await calls()).at(-1)?.action).toBe("cancel");
    await feed({ hold: false, permission: true });
    await input.fill("");
    const before = (await calls()).length;
    for (const state of [
      { permission: true },
      { permission: false, question: true },
      { question: false, secret: true },
      { secret: false, active: true },
      { active: false, status: "running" },
      { status: "completed", pause: "global" as const },
      { pause: "host" as const },
      { pause: null, online: false },
    ]) {
      await feed(state);
      await page.waitForTimeout(500);
      expect(await hint.count()).toBe(0);
      expect(await calls()).toHaveLength(before);
    }
    await feed({ online: true, turn: "uncertain", unknown: true });
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("uncertain"),
    );
    await input.fill("Draft");
    await feed({ unknown: false, result: "Saved result" });
    await input.fill("");
    await hint.waitFor();
    expect((await calls()).at(-1)?.action).toBe("show");
    expect(await hint.innerText()).toContain("Saved result");
    expect(await page.locator("body[data-sent]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test.each(hasDesktop ? [false, true] : [true])(
  "only an intentional press on the prediction button inserts a draft (mobile %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 320, height: 640 }
          : { width: 1180, height: 800 },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      const { input, hint, feed, calls, errors } = await predictions(
        page,
        mobile,
      );
      const insert = hint.getByRole("button", {
        name: copy.accept,
        exact: true,
      });
      await insert.waitFor();
      await input.focus();
      if (mobile) await page.setViewportSize({ width: 320, height: 390 });
      const point = await insert.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
      });
      expect(point.hit).toBe(true);
      const text = await hint.locator("span[dir]").boundingBox();
      if (!text) throw Error("Missing prediction text");
      if (mobile) await page.touchscreen.tap(text.x + 5, point.y);
      else await page.mouse.click(text.x + 5, point.y);
      expect(await input.inputValue()).toBe("");
      expect(await input.evaluate((el) => el === document.activeElement)).toBe(
        true,
      );

      const { x, y } = point;
      if (mobile) {
        const cdp = await page.context().newCDPSession(page);
        for (const [dx, dy] of [
          [12, 0],
          [1, -60],
          [0, 0],
        ]) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x, y }],
          });
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: x + dx, y: y + dy }],
          });
          await cdp.send("Input.dispatchTouchEvent", {
            type: dx || dy ? "touchEnd" : "touchCancel",
            touchPoints: [],
          });
        }
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 12, y);
        await page.mouse.move(x, y);
        await page.mouse.up();
        await page.mouse.down();
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
        await page.mouse.up();
      }
      expect(await input.inputValue()).toBe("");
      expect(await calls()).toHaveLength(1);
      await input.dispatchEvent("compositionstart");
      await insert.waitFor({ state: "hidden" });
      await input.dispatchEvent("compositionend");
      await insert.waitFor();
      await input.evaluate((el) =>
        el.addEventListener("blur", () => {
          el.setAttribute("data-lost-focus", "");
        }),
      );
      if (mobile) await insert.tap();
      else await insert.click();
      expect(await input.inputValue()).toBe(reply);
      expect(await input.evaluate((el) => el === document.activeElement)).toBe(
        true,
      );
      expect(await input.getAttribute("data-lost-focus")).toBeNull();
      await page.keyboard.press(mobile ? "Meta+z" : "Control+z");
      expect(await input.inputValue()).toBe("");
      await feed({ turn: "keyboard" });
      await insert.press("Enter");
      expect(await input.inputValue()).toBe(reply);
      await input.press("Meta+z");
      expect(await input.inputValue()).toBe("");
      await feed({ turn: "repeat" });
      await insert.waitFor();
      if (mobile) {
        await page.touchscreen.tap(x, y);
        await page.touchscreen.tap(x, y);
      } else {
        await page.mouse.dblclick(x, y);
      }
      expect(await input.inputValue()).toBe(reply);
      expect(
        (await calls()).filter((e) => e.action === "dismiss"),
      ).toHaveLength(3);
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  15000,
);

test.each(hasDesktop ? [false, true] : [true])(
  "prediction inserts an editable draft only on an explicit gesture (mobile %s)",
  async (mobile) => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 320, height: 640 }
          : { width: 1180, height: 800 },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: "reduce",
      });
      const { composer, input, hint, feed, calls, errors } = await predictions(
        page,
        mobile,
      );
      // Exercise both the character limit and the editor's UTF-16 offsets.
      const full = "🦊".repeat(240);
      await feed({ result: full });
      const height = () => composer.evaluate((el) => el.clientHeight);
      const original = await height();
      await hint.waitFor();
      expect(await height()).toBe(original);
      expect(await input.inputValue()).toBe("");
      expect(await input.getAttribute("placeholder")).toBe("");
      expect(await input.getAttribute("aria-keyshortcuts")).toContain("Tab");
      expect(
        await hint
          .locator("span[dir]")
          .evaluate((el) => el.scrollWidth > el.clientWidth),
      ).toBe(true);
      expect(
        await hint.evaluate(
          (el) => el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      expect(await calls()).toMatchObject([
        {
          action: "ensure",
          payload: {
            id: "source",
            scope: "a".repeat(64),
            turnId: "first",
            revision: 1,
          },
        },
      ]);
      await feed({});
      await input.click();
      await input.press("Shift+ArrowRight");
      await input.dispatchEvent("keydown", { key: "Tab", isComposing: true });
      await input.dispatchEvent("keydown", { key: "ArrowRight", repeat: true });
      expect(await input.inputValue()).toBe("");
      if (mobile) {
        // A resized WebView while the software keyboard occupies the lower screen.
        await page.setViewportSize({ width: 320, height: 385 });
        await input.tap();
        const cdp = await page.context().newCDPSession(page);
        const box = await input.boundingBox();
        if (!box) throw Error("Missing editor");
        const y = Math.round(box.y + box.height / 2);
        const swipe = async (
          x: number,
          dx: number,
          dy = 0,
          multiple = false,
        ) => {
          const points = (x: number, y: number) =>
            multiple
              ? [
                  { x, y, id: 1 },
                  { x: x + 16, y, id: 2 },
                ]
              : [{ x, y, id: 1 }];
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: points(x, y),
          });
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: points(x + dx, y + dy),
          });
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        };
        await swipe(110, -65);
        await swipe(70, 32);
        await swipe(70, 62, -60);
        await swipe(70, 70, 0, true);
        expect(await input.inputValue()).toBe("");
        await swipe(70, 84);
      } else {
        await input.press("Tab");
      }
      await hint.waitFor({ state: "hidden" });
      expect(await input.inputValue()).toBe(full);
      expect(
        await input.evaluate(
          (el) => (el as HTMLTextAreaElement).selectionStart,
        ),
      ).toBe(full.length);
      await input.press("Control+z");
      expect(await input.inputValue()).toBe("");
      expect(
        (await calls()).filter((e) => e.action === "dismiss"),
      ).toHaveLength(1);
      await feed({ turn: "next", result: reply });
      await hint.waitFor();
      await input.press("ArrowRight");
      await page.keyboard.insertText(" Please.");
      expect(await input.inputValue()).toBe(`${reply} Please.`);
      await input.fill("");
      await feed({ turn: "third" });
      await hint.waitFor();
      await input.press("Escape");
      await hint.waitFor({ state: "hidden" });
      await feed({ change: 1 });
      await page.waitForTimeout(510);
      expect(await hint.count()).toBe(0);
      expect(await page.locator("body[data-sent]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  18000,
);
