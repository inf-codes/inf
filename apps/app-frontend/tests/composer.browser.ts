import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { type Browser, chromium } from "playwright-core";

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
