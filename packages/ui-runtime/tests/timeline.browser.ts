import { expect, test } from "bun:test";
import { join } from "node:path";
import { withNotebook } from "../../../apps/core/tests/harness";
import type { Attachment, Snapshot, Turn } from "../src/client";
import { desktopHarness } from "./browser";

test("chat history, Markdown, draft actions and image notes in the packaged WebView", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const chat = {
    id: "main",
    workspaceId: "workspace",
    revision: 1,
    title: "Search across projects",
    archived: false,
  };
  const providerId = "inf.provider-codex";
  const state: Snapshot = {
    identity: { deviceId: "Mac", nodeId: "node", networkId: "mesh" },
    cursor: 1,
    projects: [{ id: "project", path: "/Atlas", name: "Atlas" }],
    workspaces: [{ id: "workspace", path: "/Atlas", projectId: "project" }],
    chats: [chat],
    turns: [],
    messages: [],
    plugins: [
      {
        id: providerId,
        version: "1.0.0",
        permissions: [],
        provider: { id: providerId, name: "Codex" },
      },
    ],
  };
  function add(user: string, reply: string, attributes: Partial<Turn> = {}) {
    const id = "turn-" + state.turns.length;
    state.turns.push({
      id,
      chatId: chat.id,
      status: "completed",
      providerId,
      ...attributes,
    });
    state.messages.push({
      id: "prompt-" + id,
      chatId: chat.id,
      turnId: id,
      role: "user",
      text: user,
    });
    if (reply)
      state.messages.push({
        id: "reply-" + id,
        chatId: chat.id,
        turnId: id,
        role: "assistant",
        text: reply,
      });
    return id;
  }
  const snippet =
    'if ((event.metaKey || event.ctrlKey) && event.key === "k") {\n  event.preventDefault();\n  openSearch();\n}';
  add(
    "Add project search. Make ⌘K open it from any screen.",
    "Added a keyboard shortcut to `useSearch.ts`. The search dialog now works across all views.\n\n```typescript\n" +
      snippet +
      "\n```",
    { providerId: "Assistant" },
  );
  const reply =
    "Tap the magnifying glass in the project list. I added a test for each screen size. All **12 tests** passed.";
  const final = add("What about the phone?", reply, {
    model: "GPT-5.4",
    usage: { used: 600, limit: 10000, input: 26961, output: 153 },
  });
  const composed: { text: string; attachments?: Attachment[] }[] = [];
  const fileRequests: object[] = [];
  let forked:
    | { turnId: string; operationId: string; chatId: string }
    | undefined;
  let output: Attachment[] = [];
  const files = [
    {
      name: "notes.txt",
      mime: "text/plain",
      data: Buffer.from("<script>not executable</script>").toString("base64"),
    },
  ];
  const blocked: string[] = [];
  const retries: string[] = [];
  let archive: Snapshot | undefined;
  const reads: { beforeTurnId?: string; limit: number }[] = [];
  let refuseRead = false;
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const log = page.getByRole("log", { name: "Messages" });
  const scroller = page.locator("[data-slot=message-viewport]");
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  const shot = async (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, name + ".png"),
      animations: "disabled",
    });
  const copied = () =>
    page.evaluate(() => document.documentElement.dataset.copied);
  try {
    if (process.env.INF_UI_EVIDENCE) console.log("Timeline screenshots", home);
    await page.route(/^https?:/, (route) => {
      blocked.push(route.request().url());
      return route.abort();
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copied = text;
          },
        },
      });
      window.addEventListener("inf:compose", (e) => {
        const detail = (e as CustomEvent).detail;
        (
          window as unknown as { captureDraft: (payload: unknown) => void }
        ).captureDraft(detail);
      });
    });
    await page.exposeFunction(
      "captureDraft",
      (payload: (typeof composed)[number]) => composed.push(payload),
    );
    await page.setViewportSize({ width: 1120, height: 776 });
    await connect(page, async (method, raw) => {
      if (method === "state.snapshot") return state;
      if (method === "events.list")
        return (raw as { after: number }).after === state.cursor
          ? []
          : [{ seq: state.cursor }];
      if (method === "network.list")
        return { ...state.identity, peers: [], configured: false, owner: true };
      if (method !== "plugin.call") throw Error(method);
      const args = raw as {
        plugin: string;
        method: string;
        params: {
          chatId: string;
          turnId: string;
          operationId: string;
          output?: boolean;
          offset?: number;
          index?: number;
          beforeTurnId?: string;
          limit: number;
        };
      };
      if (args.method === "getProvider") return { providerId, revision: 1 };
      if (args.method === "preferences") return { model: "GPT-5.4" };
      if (args.method === "queued") return [];
      if (args.method === "page" && archive) {
        const { beforeTurnId, limit } = args.params;
        reads.push({ beforeTurnId, limit });
        if (refuseRead) throw Error("History host was disconnected");
        const end = beforeTurnId
          ? archive.turns.findIndex((turn) => turn.id === beforeTurnId)
          : archive.turns.length;
        const start = Math.max(0, end - limit);
        const turns = archive.turns.slice(start, end);
        const messages = archive.messages.filter((message) =>
          turns.some((turn) => turn.id === message.turnId),
        );
        return { turns, messages, hasMore: start > 0 };
      }
      if (args.method === "retry") {
        retries.push(args.params.turnId);
        const id = add("Reconnect", "Done again", {
          retryOf: args.params.turnId,
        });
        state.cursor++;
        return state.turns.find((t) => t.id === id);
      }
      if (args.method === "attachments") {
        fileRequests.push(args.params);
        const { index, offset } = args.params;
        if (index !== undefined && offset !== undefined) {
          const image = output[index];
          const end = offset + 1024 * 1024;
          return [
            {
              ...image,
              data: image.data.slice(offset, end),
              more: end < image.data.length,
            },
          ];
        }
        return args.params.output ? output : files;
      }
      if (args.method === "fork") {
        forked = args.params;
        const next = { ...chat, id: "second", title: "Branch" };
        state.chats.push(next);
        return next;
      }
      throw Error(args.plugin + "/" + args.method);
    });
    await log.getByText("12 tests", { exact: true }).waitFor();
    const renderedCode = await log
      .locator("pre code > span")
      .evaluateAll((rows) =>
        rows.map((row) => row.lastElementChild?.textContent ?? "").join("\n"),
      );
    expect(renderedCode).toBe(snippet);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const prompt = log.locator('[data-slot="message-bubble-content"]').first();
    const geometry = await prompt.evaluate((el) => {
      const style = getComputedStyle(el);
      const surface = el.querySelector(":scope > [aria-hidden=true]");
      if (!surface || !el.parentElement) throw Error("Missing message bubble");
      return {
        line: style.lineHeight,
        padding: style.padding,
        whiteSpace: style.whiteSpace,
        corner: style.borderRadius,
        border: style.borderTopWidth,
        background: getComputedStyle(surface).backgroundColor,
        aligned:
          Math.abs(
            el.getBoundingClientRect().right -
              el.parentElement.getBoundingClientRect().right,
          ) < 1,
      };
    });
    expect(geometry).toMatchObject({
      line: "24px",
      padding: "12px 16px",
      whiteSpace: "pre-wrap",
      corner: "16px",
      border: "0px",
      aligned: true,
    });
    expect(geometry.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(
      await log
        .locator("[data-answer] p code")
        .evaluate((el) => getComputedStyle(el).padding),
    ).toBe("2px 4px");
    expect(
      await log
        .locator("[data-answer] div:has(>pre)")
        .evaluate((el) => getComputedStyle(el).maxHeight),
    ).toBe("440px");
    await shot("timeline-desktop");
    const savedReply = state.messages[1].text;
    state.messages[1].text =
      "Search is ready. Press **⌘K** and start typing a project name.\n\n- Use **↑** and **↓** to move between results.\n- Press **Enter** to open the project or **Esc** to close search.\n\nThe keyboard shortcut works in every view.";
    state.cursor++;
    await log.getByText(/Search is ready/).waitFor();
    await page.setViewportSize({ width: 390, height: 794 });
    await page.mouse.move(1, 1);
    expect(await prompt.evaluate((el) => getComputedStyle(el).maxWidth)).toBe(
      "100%",
    );
    expect(
      await log.locator("[data-answer] ul").evaluate((el) => {
        const style = getComputedStyle(el);
        if (!el.firstElementChild || !el.lastElementChild)
          throw Error("Missing list items");
        return [
          style.listStyleType,
          style.paddingLeft,
          style.marginTop,
          style.marginBottom,
          el.lastElementChild.getBoundingClientRect().top -
            el.firstElementChild.getBoundingClientRect().bottom,
        ];
      }),
    ).toEqual(["disc", "20px", "12px", "12px", 4]);
    await shot("timeline-phone");
    state.messages[1].text = savedReply;
    state.cursor++;
    await button("Copy code").click();
    expect(await copied()).toBe(snippet);
    await log
      .getByRole("button", { name: "Copy message", exact: true })
      .last()
      .click();
    expect(await copied()).toBe(reply);
    expect(
      await scroller.evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    await page.setViewportSize({ width: 320, height: 680 });
    const actions = log.locator('[data-slot="response-actions"]').last();
    const compactUsage = actions.locator("[data-compact-usage]");
    await compactUsage.waitFor();
    expect(await compactUsage.textContent()).toBe("In 26,961 · Out 153");
    const copyBox = await actions
      .getByRole("button", { name: /^(Copy message|Copied)$/ })
      .boundingBox();
    const usageBox = await compactUsage.boundingBox();
    if (!copyBox || !usageBox) throw Error("Missing message actions");
    expect(
      Math.abs(
        copyBox.y + copyBox.height / 2 - usageBox.y - usageBox.height / 2,
      ),
    ).toBeLessThan(2);
    expect(
      await scroller.evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    await editor.fill("Keep my draft");
    await button("Retry in composer").last().click();
    await page.waitForFunction(() =>
      document
        .querySelector("textarea")
        ?.value.includes("What about the phone?"),
    );
    expect(await editor.inputValue()).toBe(
      "Keep my draft\n\nWhat about the phone?",
    );
    await button("Quote in composer").last().click();
    expect(await editor.inputValue()).toContain("> " + reply);
    await button("Export chat").click();
    await button("Copy transcript").click();
    expect(await copied()).toContain("## You\n\nWhat about the phone?");
    await page.keyboard.press("Escape");
    await button("Fork chat from here").last().click();
    await log.getByText("Start a conversation").waitFor();
    expect(forked).toMatchObject({
      chatId: chat.id,
      turnId: final,
      operationId: expect.any(String),
    });
    state.chats = [chat];
    for (let i = 0; i < 20; i++) add("Question " + i, "Answer " + i);
    const data = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 260;
      canvas.height = 135;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Canvas unavailable");
      ctx.fillStyle = "#56699a";
      ctx.fillRect(0, 0, 260, 135);
      return canvas.toDataURL().split(",")[1];
    });
    output = [{ name: "sample.png", mime: "image/png", data }];
    const input = add(
      "Check [File #1]",
      "# Heading\n\n> Review only\n\n|A|B|\n|-|-|\n|ok|**yes**|\n\n![tracker](https://tracker.invalid/image) [bad](javascript:alert(1)) <img src='https://tracker.invalid/fake' onerror='alert(1)'>\n\n- One\n- Two\n\n4. Review\n5. Release",
      {
        attachments: [{ name: "notes.txt", mime: "text/plain" }],
        images: [{ name: "sample.png", mime: "image/png" }],
        activities: [
          {
            id: "read",
            kind: "tool",
            status: "completed",
            title: "Read notes",
            detail: "Read 2 lines",
          },
          {
            id: "changes",
            kind: "Changes",
            title: "index.ts",
            detail: "index.ts\n@@ -1 +1 @@\n-const one=0;\n+const one=1;",
          },
          {
            id: "command",
            kind: "Command",
            title: "bun test",
            detail: "bun test\nAll tests passed\nExit code 0",
          },
          {
            id: "plan",
            kind: "Plan",
            title: "Plan",
            detail: "- [x] **Read file**",
          },
        ],
      },
    );
    await page.reload();
    await log.getByRole("table").waitFor();
    expect(
      await log.getByRole("table").evaluate((el) => {
        const header = el.querySelector("th");
        if (!header?.parentElement) throw Error("Missing table heading");
        const row = getComputedStyle(header.parentElement);
        const cell = getComputedStyle(header);
        return [
          row.borderBottomWidth,
          row.borderBottomStyle,
          cell.fontWeight,
          cell.padding,
        ];
      }),
    ).toEqual(["1px", "solid", "500", "6px 8px"]);
    expect(await log.locator("[data-answer] li").count()).toBe(4);
    expect(
      await log.locator("[data-answer] h1").evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.marginTop, style.marginBottom, style.fontWeight];
      }),
    ).toEqual(["0px", "8px", "600"]);
    expect(
      await log.locator("[data-answer] blockquote").evaluate((el) => {
        const style = getComputedStyle(el);
        return [
          style.borderLeftWidth,
          style.borderLeftStyle,
          style.paddingLeft,
        ];
      }),
    ).toEqual(["2px", "solid", "12px"]);
    expect(
      await log
        .locator("[data-answer] ol")
        .evaluate((el) => [
          el.getAttribute("start"),
          getComputedStyle(el).listStyleType,
          getComputedStyle(el).marginBottom,
        ]),
    ).toEqual(["4", "decimal", "0px"]);
    await button("sample.png").first().scrollIntoViewIfNeeded();
    await button("sample.png").first().locator("img").waitFor();
    expect(
      await log
        .locator('img:not([src^="data:image/png;base64,"]), a, script')
        .count(),
    ).toBe(0);
    expect(blocked).toEqual([]);
    expect(fileRequests).toEqual([{ turnId: input, output: true }]);
    const change = log.locator("[data-patch]");
    await change.getByRole("button").first().click();
    await change.locator("[data-change=added]").waitFor();
    expect(await change.locator("[data-change=added]").textContent()).toContain(
      "const one=1;",
    );
    expect(
      await change.locator("[data-change=removed]").textContent(),
    ).toContain("const one=0;");
    const diffLines = await change
      .locator("[data-change=removed],[data-change=added]")
      .evaluateAll((lines) =>
        lines.map((line) => ({
          top: line.getBoundingClientRect().top,
          color: getComputedStyle(line).backgroundColor,
        })),
      );
    expect(diffLines[1].top).toBeGreaterThan(diffLines[0].top);
    expect(diffLines[1].color).not.toBe(diffLines[0].color);
    await log
      .locator("[data-activity=command]")
      .getByRole("button")
      .first()
      .click();
    await log.getByText(/All tests passed/).waitFor();
    await log.getByRole("button", { name: /Plan/ }).first().click();
    await log.getByText("Read file", { exact: true }).waitFor();
    expect(
      await scroller.evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    await change.scrollIntoViewIfNeeded();
    await shot("timeline-activities");
    await log
      .locator("[data-activity=read]")
      .getByRole("button")
      .first()
      .click();
    await log.getByText("Read 2 lines").waitFor();
    await button("notes.txt").click();
    await page
      .getByRole("dialog")
      .getByText("<script>not executable</script>")
      .waitFor();
    expect(fileRequests).toEqual([
      { turnId: input, output: true },
      { turnId: input },
    ]);
    await page.keyboard.press("Escape");
    await button("Retry in composer").last().click();
    await editor.waitFor();
    await page.waitForFunction(() =>
      document.querySelector("textarea")?.value.includes("Check [File #1]"),
    );
    expect(composed.at(-1)?.attachments).toEqual(files);
    await button("sample.png").first().click();
    const viewport = page.locator("[data-image-viewport]");
    await button("Zoom in").click();
    expect(
      await viewport.evaluate(
        (el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0,
      ),
    ).toBe(true);
    await button("Fit image").click();
    expect(
      await viewport.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button("Annotate").click();
    const canvas = button("Image canvas");
    await canvas.click({ position: { x: 50, y: 42 } });
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    await page
      .getByLabel("Annotation", { exact: true })
      .fill("Align this title");
    await button("Save note").click();
    await canvas.focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Enter");
    await page.getByLabel("Annotation", { exact: true }).fill("Second");
    await button("Save note").click();
    await button("Undo annotation").click();
    await shot("timeline-annotate");
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    await page.evaluate(() => {
      window.addEventListener(
        "inf:compose-budget",
        (event) => {
          (event as CustomEvent).detail.remaining = 1;
        },
        { once: true },
      );
    });
    await button("Add to draft").click();
    await page.getByText(/doesn’t fit this draft/).waitFor();
    expect(await button("1. Align this title").count()).toBe(1);
    await button("Add to draft").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(await editor.inputValue()).toContain(
      "Check [File #1]\n\n[Image #2] Notes on sample.png\n1. Align this title",
    );
    expect(composed.at(-1)?.attachments?.[0].data).not.toBe(data);
    expect(composed.at(-1)?.attachments?.[0].name).toBe("annotated-sample.png");
    expect(fileRequests.filter((p): boolean => "output" in p)).toEqual([
      { turnId: input, output: true },
    ]);
    await page.locator("[data-slot=preview-rail-item]").first().click();
    await button("Show previous messages").click();
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await log.getByText("useSearch.ts").waitFor();
    await page.setViewportSize({ width: 1150, height: 770 });
    await button("Fork chat from here").first().click();
    await log.getByText("Start a conversation").waitFor();
    await button("Go back").click();
    await log.getByText("useSearch.ts").waitFor();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeLessThan(400);
    await button("Jump to latest").click();
    expect(
      await scroller.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
      ),
    ).toBeLessThan(2);
    state.chats = [chat];
    state.turns = [];
    state.messages = [];
    state.identity.nodeId = "test-tools";
    await page.setViewportSize({ width: 1230, height: 1000 });
    const caption = "Drawing the night tram.";
    add("Draw a tram", caption, {
      status: "running",
      activities: [
        {
          id: "image",
          kind: "Image",
          title: "Generating image",
          status: "running",
          offset: caption.length,
          order: 1,
        },
      ],
    });
    await page.reload();
    const generation = log.locator("[data-slot=image-generation]");
    await generation.waitFor();
    const captionLine = log.getByText(caption, { exact: true });
    await captionLine.waitFor();
    for (const width of [1230, 390]) {
      await page.setViewportSize({ width, height: 850 });
      // The responsive sidebar can move the entire log between two CDP
      // calls. Read both positions in the same layout pass.
      const box = generation.locator(":scope > div");
      await expect
        .poll(() =>
          box.or(captionLine).evaluateAll((elements) => {
            if (elements.length !== 2) return Infinity;
            const [a, b] = elements.map((el) => el.getBoundingClientRect());
            return a.width && b.width ? Math.abs(a.x - b.x) : Infinity;
          }),
        )
        .toBeLessThan(2);
      expect((await box.boundingBox())?.width).toBeLessThanOrEqual(209);
      await shot(`timeline-image-${width}`);
    }
    // Complete the same turn with a real, high-entropy PNG above the IPC limit.
    const large = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1024;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Canvas unavailable");
      const pixels = ctx.createImageData(1024, 1024);
      for (let offset = 0; offset < pixels.data.length; offset += 65536)
        crypto.getRandomValues(pixels.data.subarray(offset, offset + 65536));
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL().split(",")[1];
    });
    expect(large.length).toBeGreaterThan(4 * 1024 * 1024);
    const previousOutput = output;
    const start = fileRequests.length;
    const generated = { name: "generated.png", mime: "image/png" } as const;
    output = [{ ...generated, data: large }];
    const turn = state.turns[0];
    turn.status = "completed";
    turn.images = [generated];
    turn.imagesChunked = true;
    state.cursor++;
    const preview = button(generated.name).locator("img");
    await preview.waitFor();
    expect(
      await preview.evaluate(async (el) => {
        const image = el as HTMLImageElement;
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBe(1024);
    expect(await generation.count()).toBe(0);
    const reference = await log
      .getByText(caption, { exact: true })
      .boundingBox();
    expect(
      Math.abs(
        ((await preview.boundingBox())?.x ?? -1000) - (reference?.x ?? 0),
      ),
    ).toBeLessThan(3);
    const offsets = Array.from(
      { length: Math.ceil(large.length / 1048576) },
      (_, i) => i * 1048576,
    );
    expect(fileRequests.slice(start)).toEqual(
      offsets.map((offset) => ({
        turnId: turn.id,
        output: true,
        index: 0,
        offset,
      })),
    );
    output = previousOutput;
    state.turns = [];
    state.messages = [];
    await page.setViewportSize({ width: 1230, height: 1000 });
    const intro = "I’ll check the interface. ✨\n\n";
    const offset = intro.length;
    add(
      "Verify keyboard shortcuts and their labels.",
      intro +
        "The label uses $x_i$ and `$y_j$`.\n\n$$\\frac{x}{y}$$\n\n$\\href{https://tracker.invalid}{z}$",
      {
        status: "running",
        activities: [
          {
            id: "compile",
            kind: "Command",
            title: "bun run typecheck",
            command: "bun run typecheck",
            detail: "Types checked",
            status: "completed",
            offset,
            order: 2,
            startedAt: Date.now() - 19000,
            endedAt: Date.now() - 12000,
            exitCode: 0,
          },
          {
            id: "tests",
            kind: "Command",
            title: "bun test",
            command: "bun test",
            cwd: "/Atlas",
            detail: "12 tests passed",
            status: "running",
            offset,
            order: 1,
            startedAt: Date.now() - 9500,
          },
          {
            id: "nested",
            kind: "Command",
            agentId: "worker",
            title: "bun test labels",
            detail: "2 labels checked",
            status: "completed",
          },
          {
            id: "docs",
            kind: "Citation",
            title: "Keyboard controls",
            detail: "https://example.org/help?token=drop#fragment",
          },
          {
            id: "again",
            kind: "Citation",
            title: "Duplicate",
            detail: "https://example.org/help",
          },
          {
            id: "local",
            kind: "Citation",
            title: "Local",
            detail: "http://127.0.0.1/admin",
          },
          {
            id: "private",
            kind: "Citation",
            title: "Secret",
            detail: "https://user:pass@example.org/",
          },
          {
            id: "script",
            kind: "Citation",
            title: "Code",
            detail: "javascript:alert(1)",
          },
        ],
        subagents: [
          {
            id: "worker",
            name: "Accessibility",
            task: "Check the labels",
            status: "completed",
            result: "Both actions have **names**.",
          },
        ],
        steers: ["Include mobile."],
        usage: { used: 808, limit: 30000, input: 428, output: 380 },
      },
    );
    await page.reload();
    const commands = log.locator("[data-commands='2']");
    await commands.getByRole("button", { name: /Running 2 commands/ }).click();
    const active = commands.locator("[data-activity=tests]");
    await active.getByRole("button").first().click();
    await active.getByText("12 tests passed").waitFor();
    const running = log.locator("[data-running-commands]");
    await running.waitFor();
    // Tool calls, subagents and command groups share one inset and have no
    // surrounding card. Expanding a group must not overlap adjacent controls.
    for (const control of [
      running.locator("summary"),
      log.locator("[data-agent-panel]").getByRole("button").first(),
      commands.getByRole("button").first(),
      active.getByRole("button").first(),
    ]) {
      expect(
        await control.evaluate((el) => {
          const style = getComputedStyle(el);
          return [
            style.paddingInlineStart,
            style.paddingInlineEnd,
            style.minHeight,
          ];
        }),
      ).toEqual(["12px", "12px", "32px"]);
    }
    expect(
      await running.evaluate((el) => getComputedStyle(el).borderLeftWidth),
    ).toBe("0px");
    await running.locator("summary").click();
    await running.getByText("12 tests passed", { exact: true }).waitFor();
    expect(
      await running
        .locator("ul")
        .evaluate((el) => getComputedStyle(el).listStyleType),
    ).toBe("none");
    await running.locator("summary").press("Enter");
    await running.locator("ul").waitFor({ state: "hidden" });
    expect(
      await commands
        .locator("[data-activity]")
        .first()
        .getAttribute("data-activity"),
    ).toBe("tests");
    const order = await log
      .locator("[data-slot=turn-activity] > :is([data-answer],[data-commands])")
      .evaluateAll((nodes) =>
        nodes.map((el) =>
          el.hasAttribute("data-answer") ? "text" : "commands",
        ),
      );
    expect(order).toEqual(["text", "commands", "text"]);
    await log.getByText("428 input · 380 output tokens").waitFor();
    await log.locator("[data-formula=inline] math").waitFor();
    await log.locator("[data-formula=display] math").waitFor();
    expect(await log.locator("math").count()).toBe(2);
    expect(
      await log.locator("[data-answer] :is(a,img,script,iframe)").count(),
    ).toBe(0);
    expect(blocked).toEqual([]);
    await log.getByText("$y_j$", { exact: true }).waitFor();
    expect(await log.locator("[data-activity=nested]").count()).toBe(0);
    await page.mouse.move(1, 1);
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await shot("timeline-tools");
    await log.locator("[data-agent-panel]").getByRole("button").first().click();
    const child = log.locator("[data-subagent=worker]");
    await child.getByRole("button").first().click();
    await child.getByText("names", { exact: true }).waitFor();
    await child
      .locator("[data-activity=nested]")
      .getByRole("button")
      .first()
      .click();
    await child.getByText("2 labels checked").waitFor();
    await child.getByRole("button").first().click();
    await log.locator("[data-agent-panel]").getByRole("button").first().click();
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("inf:subagent", {
          detail: { chatId: "main", turnId: "turn-0", subagentId: "worker" },
        }),
      ),
    );
    await child.getByText("2 labels checked").waitFor();
    await child.locator("button:focus").waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 320, height: 680 });
    await child.scrollIntoViewIfNeeded();
    await shot("timeline-agent");
    expect(
      await running
        .locator("summary")
        .evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
    expect(
      await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    state.turns[0].activities?.push({
      id: "tests",
      kind: "Command",
      title: "bun test",
      detail: "14 tests passed",
      status: "completed",
      offset: offset + 5,
      endedAt: Date.now(),
      exitCode: 0,
    });
    state.turns[0].status = "completed";
    state.cursor++;
    await commands.getByRole("button", { name: /Ran 2 commands/ }).waitFor();
    await active.getByText("14 tests passed").waitFor();
    await log.getByRole("button", { name: /1 source/i }).click();
    const link = log.getByRole("link", { name: /Keyboard controls/ });
    await link.waitFor();
    expect(await link.getAttribute("href")).toBe("https://example.org/help");
    expect(await link.getAttribute("rel")).toContain("noopener");
    expect(await log.getByRole("link").count()).toBe(1);
    expect(await log.locator("img,script,iframe").count()).toBe(0);
    expect(blocked).toEqual([]);

    expect(await log.locator("[data-running-commands]").count()).toBe(0);
    expect(await active.count()).toBe(1);
    await active.scrollIntoViewIfNeeded();
    await shot("timeline-commands");
    const interrupted = add("Reconnect", "", { status: "interrupted" });
    state.cursor++;
    await button("Retry turn").click();
    await page.getByText(/original request may already have run/).waitFor();
    await page.keyboard.press("Escape");
    expect(retries).toEqual([]);
    await button("Retry turn").click();
    await button("Send again").click();
    await log.getByText("Done again").waitFor();
    expect(retries).toEqual([interrupted]);
    expect(await button("Retry turn").count()).toBe(0);
    chat.archived = true;
    add("Retry later", "", { status: "failed", error: "Provider offline" });
    add("Cancelled", "", { status: "cancelled" });
    await page.reload();
    await page.getByText("Archived chat. Restore it to continue.").waitFor();
    await log.getByText("Provider offline").waitFor();
    await log.getByText("Stopped", { exact: true }).waitFor();
    await log.getByText("Interrupted. No messages were resent.").waitFor();
    expect(await editor.count()).toBe(0);
    expect(await button("Fork chat from here").count()).toBe(0);
    expect(await button("Retry in composer").count()).toBe(0);
    expect(await button("Retry turn").count()).toBe(0);
    expect(await button("Rename chat").count()).toBe(0);
    state.turns = [];
    state.messages = [];
    files[0] = output[0];
    const picture = add(
      "Invitations for $x+1$ guests [Image #1]",
      "Two drafts.",
      {
        attachments: [{ name: "sample.png", mime: "image/png" }],
        model: "Demo",
      },
    );
    await page.reload();
    await log.locator("[data-from=user] [data-formula=inline] math").waitFor();
    await log.getByText("Image #1", { exact: true }).waitFor();
    const thumbnail = button("sample.png").locator("img");
    await thumbnail.waitFor();
    expect(
      await thumbnail.evaluate((img) =>
        (img as HTMLImageElement)
          .decode()
          .then(() => (img as HTMLImageElement).naturalWidth),
      ),
    ).toBe(260);
    expect(fileRequests.at(-1)).toEqual({ turnId: picture });
    const requests = fileRequests.length;
    state.cursor++;
    state.messages[1].text = "Sent drafts.";
    await log.getByText("Sent drafts.").waitFor();
    await button("sample.png").click();
    await page.getByRole("dialog").waitFor();
    expect(fileRequests).toHaveLength(requests);
    await page.keyboard.press("Escape");
    state.turns = [];
    state.messages = [];
    for (let i = 0; i < 54; i++) add("Archive entry " + i, "Answer " + i);
    archive = structuredClone(state);
    state.chats = [{ ...chat, hasMore: true }];
    state.turns = [];
    state.messages = [];
    await page.reload();
    await log.getByText("Archive entry 53", { exact: true }).waitFor();
    await log.locator('[aria-setsize="40"]').first().waitFor();
    expect(await log.locator("[data-virtual-row]").count()).toBeLessThan(40);
    expect(reads).toEqual([{ beforeTurnId: undefined, limit: 20 }]);
    await button("Export chat").click();
    await button("Copy transcript").click();
    expect((await copied())?.split("## You\n\nArchive entry ").length).toBe(55);
    expect(await copied()).toContain("## You\n\nArchive entry 0\n");
    expect(reads[1]).toEqual({ beforeTurnId: "turn-34", limit: 100 });
    await page.keyboard.press("Escape");
    await scroller.evaluate((el) => (el.scrollTop = 0));
    refuseRead = true;
    await button("Show previous messages").click();
    await log.getByText(/History host was disconnected/).waitFor();
    refuseRead = false;
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const frame = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    await frame();
    const anchor = log.locator("[data-turn='turn-34']");
    const top = await anchor.evaluate((el) => el.getBoundingClientRect().top);
    await button("Retry loading history").click();
    await log.locator('[aria-setsize="80"]').first().waitFor();
    await frame();
    expect(
      Math.abs(
        top - (await anchor.evaluate((el) => el.getBoundingClientRect().top)),
      ),
    ).toBeLessThan(2);
    expect(reads.at(-1)).toEqual({ beforeTurnId: "turn-34", limit: 20 });
    state.turns = archive.turns.slice(-5);
    state.messages = archive.messages.slice(-10);
    state.messages[state.messages.length - 1].text =
      "New version of the latest response";
    state.cursor++;
    await button("Jump to latest").click();
    await log.getByText("New version of the latest response").waitFor();
    await log.locator('[aria-setsize="80"]').first().waitFor();
    expect(await log.getByText("Answer 53", { exact: true }).count()).toBe(0);
    await button("Show previous messages").click();
    await log.locator('[aria-setsize="108"]').first().waitFor();
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await log.getByText("Archive entry 0", { exact: true }).waitFor();
    expect(await log.locator("[data-virtual-row]").count()).toBeLessThan(108);
    expect(await button("Show previous messages").count()).toBe(0);
    expect(errors).toEqual([]);
  } catch (error) {
    console.log("Errors", errors);
    await shot("timeline-error").catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}, 45000);

test("real Core returns archived notebook content and preserves a fork without resubmitting its prompt", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = await withNotebook();
  const page = browser.pages()[0];
  try {
    const { chat } = await core.open("Notebook");
    const file = {
      name: "saved.txt",
      mime: "text/plain",
      data: Buffer.from("This is an isolated note.").toString("base64"),
    };
    const turn = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-notes",
      text: "A note [File #1]",
      operationId: crypto.randomUUID(),
      attachments: [file],
    });
    await core.waitFor(turn.id, "completed");
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const log = page.getByRole("log");
    await button("saved.txt").click();
    await page
      .getByText("This is an isolated note.", { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await log.getByRole("button", { name: "Fork chat from here" }).click();
    await page
      .getByRole("heading", { name: "Fork · Notebook", exact: true })
      .waitFor();
    const snapshot: Snapshot = await core.call("state.snapshot");
    expect(snapshot.chats).toHaveLength(2);
    const next = snapshot.chats.find((c) => c.id !== chat.id);
    if (!next) throw Error("Missing fork");
    expect(snapshot.messages.map((m) => m.text)).toEqual([
      "A note [File #1]",
      "A note [File #1]",
    ]);
    await core.conversation("update", {
      chatId: next.id,
      expectedRevision: next.revision,
      archived: true,
    });
    await page.getByText("Archived chat. Restore it to continue.").waitFor();
    await button("saved.txt").click();
    await page
      .getByText("This is an isolated note.", { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, "timeline-real.png"),
        animations: "disabled",
      });
    await button("Go back").click();
    const request = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      operationId: crypto.randomUUID(),
      text: "/ask Continue?",
    });
    await core.waitFor(request.id, "waiting_for_input");
    await log.getByText("Continue?", { exact: true }).waitFor();
    const answer = page.getByRole("textbox", { name: "Reply", exact: true });
    await answer.fill("yes");
    await answer.press("Enter");
    await log.getByText("Echo: yes", { exact: true }).waitFor();
    expect(await log.getByText("Continue?", { exact: true }).count()).toBe(0);
    const failed = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      operationId: crypto.randomUUID(),
      text: "/fail",
      attachments: [file],
    });
    await core.waitFor(failed.id, "failed");
    await button("Retry turn").click();
    await button("Send again").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const after: Snapshot = await core.call("state.snapshot");
    const reruns = after.turns.filter((t) => t.retryOf === failed.id);
    expect(reruns).toHaveLength(1);
    expect(reruns[0].permission).toBe("read-only");
    expect(reruns[0].attachments).toEqual([
      { name: file.name, mime: file.mime },
    ]);
    await core.waitFor(reruns[0].id, "failed");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
