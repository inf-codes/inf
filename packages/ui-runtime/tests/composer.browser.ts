import { expect, test } from "bun:test";
import { join } from "node:path";
import { start, withNotebook } from "../../../apps/core/tests/harness";
import type { Attachment, Snapshot, Turn } from "../src/client";
import { desktopHarness } from "./browser";

type Submission = {
  text: string;
  providerId: string;
  operationId: string;
  attachments?: Attachment[];
  model?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: string;
  permission?: string;
};

// Exercise the real packaged view against a deterministic local bridge. No
// credentials, files outside the fixture, agent binary or paid requests.
test("composer keeps drafts, previews attachments and queues a message with explicit turn options", async () => {
  const { browser, connect, errors, home } = await desktopHarness();
  const page = browser.pages()[0];
  const chatId = "chat";
  const provider = "inf.provider-codex";
  let preference = "inf.provider-test";
  let version = 0;
  const ids = [
    preference,
    provider,
    "inf.provider-notes",
    "inf.provider-acp",
    "inf.provider-claude",
  ];
  const state: Snapshot = {
    identity: { deviceId: "Mac", nodeId: "node", networkId: "network" },
    projects: [{ id: "repo", name: "Atlas", path: "/Atlas" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/Atlas" }],
    chats: [
      {
        id: chatId,
        title: "Search across projects",
        workspaceId: "ws",
        revision: 1,
      },
    ],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: ids.map((id, n) => ({
      id,
      version: "0.1.0",
      permissions: [],
      provider: {
        id,
        name: ["Test", "Codex", "No assistant", "ACP", "Claude Code"][n],
      },
    })),
  };
  const submissions: Submission[] = [];
  const steers: Submission[] = [];
  let queue: { id: string; text: string }[] = [];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const composer = page.getByRole("form", { name: "Message composer" });
  async function checkPickerBorders(compact: boolean) {
    const panel = page
      .locator(
        compact
          ? '[data-slot="sheet-content"]'
          : '[data-slot="popover-content"]',
      )
      .filter({ has: page.getByRole("searchbox") });
    await panel.getByRole("slider", { name: "Reasoning effort" }).waitFor();
    const borders = await panel.evaluate((popup) => {
      const top = popup.querySelector(".border-t");
      const right = popup.querySelector<HTMLElement>(".border-r");
      const bottom = popup.querySelector(".border-b:has(input)");
      const search = popup.querySelector("input");
      if (!top || !right || !bottom || !search)
        throw Error("Missing model picker separators or search field");
      const separators = [
        getComputedStyle(top).borderTop,
        getComputedStyle(right).borderRight,
        getComputedStyle(bottom).borderBottom,
      ];
      const old = right.style.borderRightColor;
      right.style.borderRightColor = "rgb(11, 22, 33)";
      const inline = getComputedStyle(right).borderRight;
      right.style.borderRightColor = old;
      return {
        separators,
        inline,
        panel: getComputedStyle(popup).borderTop,
        search: getComputedStyle(search).borderTopWidth,
      };
    });
    const divider = "1px solid rgb(45, 47, 50)";
    expect(borders).toEqual({
      separators: [divider, divider, divider],
      panel: compact ? divider : "1px solid rgb(74, 77, 82)",
      inline: "1px solid rgb(11, 22, 33)",
      search: "0px",
    });
  }
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `${name}.png`),
      animations: "disabled",
    });
  if (process.env.INF_UI_EVIDENCE) console.info("Composer evidence", home);
  let fail = true;
  let stops = 0;
  let offline = false;
  let skillLookups = 0;
  try {
    await page.emulateMedia({ colorScheme: "dark" });
    await connect(page, async (method, payload) => {
      if (offline && (method === "events.list" || method === "state.snapshot"))
        throw Error("Node offline");
      if (method === "events.list")
        return (payload as { after: number }).after < state.cursor
          ? [{ seq: state.cursor }]
          : [];
      if (method === "network.list")
        return { configured: false, owner: true, peers: [], ...state.identity };
      if (method === "state.snapshot") return state;
      if (method === "turns.cancel") {
        if (++stops === 1) return {};
        state.turns[0].status = "cancelled";
        state.cursor++;
        return state.turns[0];
      }
      if (method === "turns.respond") {
        expect(payload).toMatchObject({
          answer: "Allow once",
          interactionId: "request",
        });
        state.turns[0].status = "completed";
        state.turns[0].interactionId = null;
        state.cursor++;
        return state.turns[0];
      }
      if (method !== "plugin.call") return [];
      const rpc = payload as {
        method: string;
        plugin: string;
        params: Submission & { id: string; path: string };
      };
      if (rpc.plugin === "inf.provider-acp" && rpc.method === "catalog")
        return {
          models: [
            {
              id: "alternate",
              name: "Alternate",
              default: true,
              sessionOptions: [
                { id: "thinking", name: "Thinking", currentValue: false },
              ],
            },
          ],
          commands: [{ name: "/diagnose", description: "Inspect a service" }],
        };
      if (rpc.plugin === provider) {
        if (rpc.method === "skills") {
          skillLookups++;
          return [{ name: "review", description: "Review project changes" }];
        }
        if (rpc.method === "preferences")
          return { model: "gpt-example", revision: 1 };
        if (rpc.method === "check")
          return {
            connected: true,
            signedIn: true,
            models: [
              {
                id: "gpt-example",
                name: "Example",
                default: true,
                supportedEfforts: ["low"],
              },
              {
                id: "gpt-demo",
                name: "Demo",
                default: false,
                supportedEfforts: ["low", "high"],
                serviceTiers: ["default", "fast"],
                plan: true,
              },
              ...Array.from({ length: 240 }, (_, index) => ({
                id: `test-${index}`,
                name: `Test ${index}`,
                default: false,
              })),
            ],
          };
      }
      if (rpc.plugin === "inf.files") {
        if (rpc.method === "list")
          return rpc.params.path
            ? [{ kind: "file", name: "demo.ts", path: "src/demo.ts" }]
            : [{ kind: "directory", name: "src", path: "src" }];
        expect(rpc.params.path).toBe("src/demo.ts");
        return { content: "export const ok = true;" };
      }
      if (rpc.plugin !== "inf.conversation") return [];
      switch (rpc.method) {
        case "getProvider":
          return { providerId: preference, revision: version };
        case "setProvider":
          preference = rpc.params.providerId;
          state.cursor++;
          return { revision: ++version };
        case "send": {
          submissions.push(rpc.params);
          if (fail) {
            fail = false;
            throw Error("Connection interrupted");
          }
          const turn: Turn = {
            id: "turn",
            chatId,
            providerId: preference,
            status: "running",
            model: rpc.params.model,
            usage: { used: 600, limit: 10000 },
            canSteer: true,
          };
          state.turns = [turn];
          state.messages = [
            {
              id: "message",
              chatId,
              turnId: "turn",
              role: "user",
              text: rpc.params.text,
            },
          ];
          state.cursor++;
          return turn;
        }
        case "queue":
          submissions.push(rpc.params);
          queue.push({ id: "pending", text: rpc.params.text });
          state.cursor++;
          return queue[0];
        case "steer":
          steers.push(rpc.params);
          if (steers.length === 1) return {};
          return { id: "steered", accepted: true };
        case "dequeue":
          queue = queue.filter((q) => q.id !== rpc.params.id);
          state.cursor++;
          return {};
        case "queued":
          return queue;
        default:
          return [];
      }
    });
    await input.fill("Keep this draft");
    await button("Add attachment").click();
    const picker = page.waitForEvent("filechooser");
    await page
      .getByRole("menuitem", { name: /Attach images and files/ })
      .click();
    await (await picker).setFiles({
      name: "note.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Review <strong>this</strong>"),
    });
    await button("Preview note.txt").click();
    const dialog = page.getByRole("dialog", { name: "note.txt" });
    await dialog.getByRole("button", { name: "Copy attachment" }).waitFor();
    expect(await dialog.locator("pre").textContent()).toBe(
      "Review <strong>this</strong>",
    );
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.reload();
    await button("Remove note.txt").waitFor();
    expect(await input.inputValue()).toContain("Keep this draft");
    await button("Remove note.txt").click();
    await input.fill("Look at @s");
    await page.getByRole("button", { name: /^src/ }).waitFor();
    await input.press("Tab");
    await page.getByRole("button", { name: "demo.ts", exact: true }).waitFor();
    await input.press("Enter");
    await button("Preview demo.ts").waitFor();
    expect((await input.inputValue()).trim()).toBe("Look at [File #1]");
    await input.evaluate((el) => {
      const clip = new DataTransfer();
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const bytes = Uint8Array.from(
        atob(canvas.toDataURL().split(",")[1]),
        (c) => c.charCodeAt(0),
      );
      clip.items.add(new File([bytes], "shot.png", { type: "image/png" }));
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clip,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await button("Preview shot.png").click();
    await button("Zoom in").click();
    await button("Fit image").click();
    await button("Annotate").waitFor();
    await button("Download image").waitFor();
    await page.keyboard.press("Escape");
    await button("Image canvas").waitFor({ state: "detached" });
    await button("Preview shot.png").waitFor();
    await input.evaluate((el) => {
      const drag = new DataTransfer();
      drag.items.add(new File(["dropped"], "drop.txt", { type: "text/plain" }));
      el.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: drag,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const chip = (name: string) => page.locator(`[data-inline-file="${name}"]`);
    await chip("drop.txt").waitFor();
    await page.getByText("Preparing attachments…").waitFor({ state: "hidden" });
    await shot("chips");
    const edited = await input.inputValue();
    const budget = () =>
      page.evaluate(() => {
        const detail = { chatId: "chat", remaining: 0 };
        window.dispatchEvent(new CustomEvent("inf:compose-budget", { detail }));
        return detail.remaining;
      });
    const bytes = await budget();
    expect(bytes).toBe(35 * 1024 * 1024);
    await input.evaluate((el) => {
      const field = el as HTMLTextAreaElement;
      const end = field.value.indexOf("[File #3]") + "[File #3]".length;
      field.setSelectionRange(end, end);
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Backspace",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(await input.inputValue()).toBe(edited);
    await input.press("Backspace");
    await button("Remove drop.txt").waitFor({ state: "detached" });
    expect(await budget()).toBe(bytes);
    await input.press("Control+z");
    await button("Remove drop.txt").waitFor();
    expect(await input.inputValue()).toBe(edited);
    await button("Remove drop.txt").click();
    await input.evaluate((el) => {
      const field = el as HTMLTextAreaElement;
      const start = field.value.indexOf("[File #1]");
      field.setSelectionRange(start, start);
      field.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "deleteContentForward",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await button("Remove demo.ts").waitFor({ state: "detached" });
    expect(await input.inputValue()).toContain("[Image #1]");
    await chip("shot.png").waitFor();
    expect(await chip("shot.png").textContent()).toContain("Image 1");
    const handled = await page.evaluate(
      () =>
        !window.dispatchEvent(
          new CustomEvent("inf:compose", {
            cancelable: true,
            detail: {
              chatId: "chat",
              text: "Look here [File #1]",
              attachments: [
                { name: "extra.txt", mime: "text/plain", data: btoa("extra") },
              ],
            },
          }),
        ),
    );
    expect(handled).toBe(true);
    expect(await input.inputValue()).toContain("Look here [File #2]");
    const before = await input.inputValue();
    expect(
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("inf:compose", {
            cancelable: true,
            detail: {
              chatId: "chat",
              text: "Broken",
              attachments: [
                { name: "broken.txt", mime: "text/plain", data: "!!" },
              ],
            },
          }),
        ),
      ),
    ).toBe(true);
    expect(await input.inputValue()).toBe(before);
    await page.getByLabel("Choose text file").setInputFiles({
      name: "text.md",
      mimeType: "text/plain",
      buffer: Buffer.from("Editable content"),
    });
    await page.waitForFunction(() =>
      document.querySelector("textarea")?.value.includes("Editable content"),
    );
    await button("Model and reasoning").click();
    await button("Show models for Codex").click();
    const iconFill = (label: string) =>
      button(label)
        .locator('[data-slot="provider-icon"]')
        .evaluate((icon) => getComputedStyle(icon).fill);
    const fills = await Promise.all(
      ["Codex", "ACP", "Claude Code"].map((name) =>
        iconFill(`Show models for ${name}`),
      ),
    );
    expect(new Set(fills).size).toBe(3);
    await button("Example").click();
    await button("Read only").waitFor();
    expect(await iconFill("Model and reasoning")).toBe(fills[0]);
    expect(skillLookups).toBe(0);
    const content = await input.inputValue();
    await input.fill(`${content}\n$rev`);
    await page
      .getByRole("button", { name: /Review project changes/ })
      .waitFor();
    await input.press("Tab");
    expect(await input.inputValue()).toBe(`${content}\n$review `);
    await input.fill(`${content}\n/skill`);
    await page.getByRole("button", { name: /Use a Codex skill/ }).click();
    await page.getByRole("button", { name: /Review project changes/ }).click();
    expect(await input.inputValue()).toBe(`${content}\n$review `);
    expect(skillLookups).toBe(2);
    await button("Model and reasoning").click();
    const search = page.getByRole("searchbox");
    await page.locator("[data-model-position]").first().waitFor();
    expect(await page.locator("[data-model-position]").count()).toBeLessThan(
      60,
    );
    await search.press("ArrowDown");
    await page.keyboard.press("End");
    await page.locator("[data-model-position='241']:focus").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.locator("[data-model-position='0']:focus").waitFor();
    await search.fill("ACP alternate");
    await button("Alternate").waitFor();
    await search.fill("codex demo");
    await button("Demo").click();
    await search.waitFor({ state: "hidden" });
    await button("Model and reasoning").click();
    await page.getByRole("slider", { name: "Reasoning effort" }).press("End");
    await page.getByRole("combobox", { name: "Speed" }).click();
    await page.getByRole("option", { name: "Fast", exact: true }).click();
    await checkPickerBorders(false);
    // Older, independently shipped workbenches reset borders after ui.css.
    // Separators must keep the theme color even when such a view is reloaded.
    await page.addStyleTag({
      content: "@layer base { * { border: 0 solid } }",
    });
    await checkPickerBorders(false);
    await shot("picker");
    expect(await button("Apply").count()).toBe(0);
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    await input.fill(`${await input.inputValue()}\n/plan`);
    await page.getByRole("button", { name: /Turn on plan mode/ }).click();
    await page.locator('[data-chat-model][title*="Plan"]').waitFor();
    await button("Read only").click();
    await page.getByRole("menuitemradio", { name: /Workspace write/ }).click();
    await button("Workspace write").waitFor();
    await button("Workspace write").click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    await page
      .getByRole("dialog", { name: "Give Codex full access?" })
      .waitFor();
    await button("Cancel").click();
    await button("Workspace write").waitFor();
    await shot("desktop-draft");
    await button("Send message").click();
    await composer
      .getByText("Connection interrupted", { exact: false })
      .waitFor();
    expect(await input.inputValue()).toContain("Editable content");
    await button("Send message").click();
    await button("Stop").waitFor();
    expect(submissions[0]).toEqual(submissions[1]);
    expect(submissions[1]).toMatchObject({
      providerId: provider,
      model: "gpt-demo",
      effort: "high",
      serviceTier: "fast",
      promptMode: "plan",
      permission: "workspace-write",
    });
    expect(submissions[1].attachments?.map((a) => a.name)).toEqual([
      "shot.png",
      "extra.txt",
    ]);
    await button("Workspace write").waitFor();
    await button("6% context used").waitFor();
    await input.fill("Correct this now");
    await button("Send a follow-up now").click();
    await button("I checked").waitFor();
    expect(await input.inputValue()).toBe("Correct this now");
    expect(await button("Queue message").isDisabled()).toBe(true);
    await button("I checked").click();
    await button("Send a follow-up now").click();
    await button("Send a follow-up now").waitFor({ state: "detached" });
    expect(steers).toHaveLength(2);
    expect(steers[0].operationId).toBe(steers[1].operationId);
    await input.fill("Next task");
    await button("Queue message").click();
    await button("Remove from queue").waitFor();
    expect(submissions.at(-1)).toMatchObject({
      text: "Next task",
      permission: "workspace-write",
    });
    await shot("desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("phone");
    await button("Model and reasoning").click();
    await search.waitFor();
    await page.waitForFunction(() => {
      const sheet = document.querySelector('[data-slot="sheet-content"]');
      return (
        !!sheet &&
        sheet.getBoundingClientRect().bottom <= innerHeight + 1 &&
        sheet.getBoundingClientRect().height > 170
      );
    });
    await checkPickerBorders(true);
    await shot("picker-mobile");
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    expect(
      await composer.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button("Remove from queue").click();
    await button("Remove from queue").waitFor({ state: "detached" });
    expect(queue).toHaveLength(0);
    await page.setViewportSize({ width: 320, height: 680 });
    await input.fill("Return to me");
    await button("Queue message").waitFor();
    await shot("small");
    expect(
      await composer.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.setViewportSize({ width: 724, height: 740 });
    await shot("compact");
    expect(
      await composer.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button("Stop").click();
    await composer.getByText(/Stop not confirmed/).waitFor();
    expect(await button("Stop").isDisabled()).toBe(true);
    expect(stops).toBe(1);
    await button("I checked").click();
    await button("Workspace write").click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    await page
      .getByRole("dialog", { name: "Give Codex full access?" })
      .getByRole("button", { name: "Allow for all chats" })
      .click();
    await button("Full access").waitFor();
    offline = true;
    await page.locator('button[aria-label="Queue message"]:disabled').waitFor();
    const sent = submissions.length;
    await input.press("Enter");
    expect(submissions).toHaveLength(sent);
    expect(await input.inputValue()).toBe("Return to me");
    offline = false;
    await page.locator('button[aria-label="Queue message"]:enabled').waitFor();
    await button("Full access").waitFor();
    Object.assign(state.turns[0], {
      status: "waiting_for_input",
      interactionId: "request",
      question: "Allow this?",
      choices: ["Allow once", "Decline"],
    });
    state.cursor++;
    await button("Allow once").waitFor();
    await shot("approval");
    expect(await button("Always allow").count()).toBe(0);
    await button("Allow once").click();
    await input.waitFor();
    expect(await input.inputValue()).toBe("Return to me");
    await button("Full access").waitFor();
    await button("Send message").click();
    await button("Stop").waitFor();
    expect(submissions.at(-1)?.permission).toBe("full");
    await input.fill("Follow up with the same permissions");
    await button("Queue message").click();
    await button("Remove from queue").waitFor();
    expect(submissions.at(-1)).toMatchObject({
      permission: "full",
      text: "Follow up with the same permissions",
    });
    await button("Full access").click();
    await page.getByRole("menuitemradio", { name: /Read only/ }).click();
    await button("Remove from queue").click();
    await button("Remove from queue").waitFor({ state: "detached" });
    await input.fill("Inspect only");
    await button("Queue message").click();
    await button("Remove from queue").waitFor();
    expect(submissions.at(-1)?.permission).toBe("read-only");
    state.chats[0].archived = true;
    state.cursor++;
    await input.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } catch (reason) {
    await shot("failure");
    console.log("Browser diagnostics", errors);
    throw reason;
  } finally {
    await browser.close();
  }
}, 45000);

test("Codex permissions follow this computer across chats and reloads, and cannot be restored by a late receipt", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const full = button("Full access");
  const id = "inf.provider-codex";
  const notebook = "inf.provider-notes";
  let provider = id;
  const state: Snapshot = {
    identity: { networkId: "n", nodeId: "owner", deviceId: "Mac" },
    projects: [{ id: "repo", path: "/Atlas", name: "Atlas" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/Atlas" }],
    chats: [{ id: "old", title: "Other chat", workspaceId: "ws", revision: 1 }],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: [
      { id, version: "1", permissions: [], provider: { id, name: "Codex" } },
      {
        id: notebook,
        version: "1",
        permissions: [],
        provider: { id: notebook, name: "No assistant" },
      },
    ],
  };
  const sent: Submission[] = [];
  const receipt = Promise.withResolvers<void>();
  try {
    await connect(page, async (method, payload) => {
      if (method === "network.list") return { configured: false, peers: [] };
      if (method === "events.list")
        return (payload as { after: number }).after < state.cursor
          ? [{ seq: state.cursor }]
          : [];
      if (method === "state.snapshot") return state;
      if (method !== "plugin.call") return [];
      const rpc = payload as { method: string; params: Submission };
      switch (rpc.method) {
        case "getProvider":
          return { providerId: provider, revision: 0 };
        case "preferences":
          return { model: "", revision: 0 };
        case "check":
          return { models: [] };
        case "chat": {
          const created = {
            id: "created",
            title: "Created chat",
            workspaceId: "ws",
            revision: 1,
          };
          state.chats.push(created);
          state.cursor++;
          return created;
        }
        case "send":
          sent.push(rpc.params);
          if (sent.length === 1) throw Error("Rejected by provider");
          if (sent.length === 3) await receipt.promise;
          return { id: `turn-${sent.length}`, chatId: "created" };
      }
      return [];
    });
    await button("New chat in Atlas").click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    await button("Read only").click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    await page.getByText(/current and future chats/).waitFor();
    await button("Allow for all chats").click();
    await input.fill("First message");
    await button("Send message").click();
    await page.getByText(/Rejected by provider/).waitFor();
    await full.waitFor();
    await button("Send message").click();
    await page.getByRole("heading", { name: "Created chat" }).waitFor();
    await full.waitFor();
    expect(sent[0]).toMatchObject({ chatId: "created", permission: "full" });
    expect(sent[1]).toEqual(sent[0]);
    await button("New chat in Atlas").click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    await full.waitFor();
    await button("Other chat").click();
    await full.waitFor();
    await button("Created chat").click();
    await full.waitFor();
    await input.fill("Second message");
    await button("Send message").click();
    await expect.poll(() => sent.length).toBe(3);
    expect(sent[2]).toMatchObject({ chatId: "created", permission: "full" });
    await button("Other chat").click();
    await full.click();
    await page.getByRole("menuitemradio", { name: /Read only/ }).click();
    await button("Created chat").click();
    await button("Read only").waitFor();
    state.plugins[0].enabled = false;
    state.cursor++;
    await page.getByText(/Provider unavailable/).waitFor();
    receipt.resolve();
    await expect.poll(() => input.inputValue()).toBe("");
    state.plugins[0].enabled = true;
    state.cursor++;
    await button("Read only").click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    await button("Allow for all chats").click();
    await full.waitFor();
    await input.fill("Keep this draft");
    await page.reload();
    await full.waitFor();
    expect(await input.inputValue()).toBe("Keep this draft");
    for (const field of ["networkId", "deviceId", "nodeId"] as const) {
      const original = state.identity[field];
      state.identity[field] = "other";
      await page.reload();
      await button("Read only").waitFor();
      state.identity[field] = original;
      await page.reload();
      await full.waitFor();
    }
    provider = notebook;
    await page.reload();
    await page.locator('[data-chat-model][title*="No assistant"]').waitFor();
    expect(await full.count()).toBe(0);
    await button("Send message").click();
    await expect.poll(() => input.inputValue()).toBe("");
    expect(sent[3].providerId).toBe(notebook);
    expect(sent[3].permission).toBeUndefined();
    provider = id;
    await page.reload();
    await full.click();
    await page.getByRole("menuitemradio", { name: /Automatic review/ }).click();
    await button("Automatic review").waitFor();
    await page.reload();
    await button("Automatic review").waitFor();
    await input.fill("Review automatically");
    await button("Send message").click();
    await expect.poll(() => input.inputValue()).toBe("");
    expect(sent[4].permission).toBe("auto");
    await button("Automatic review").click();
    await page.getByRole("menuitemradio", { name: /Read only/ }).click();
    await page.reload();
    await button("Read only").waitFor();
    expect(errors).toEqual([]);
  } finally {
    receipt.resolve();
    await browser.close();
  }
}, 30000);

test("revoking access in another window blocks a stale first send and preserves the draft", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const other = await browser.newPage();
  const id = "inf.provider-codex";
  const state: Snapshot = {
    identity: { networkId: "n", nodeId: "owner", deviceId: "Mac" },
    projects: [{ id: "repo", path: "/Atlas", name: "Atlas" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/Atlas" }],
    chats: [{ id: "old", title: "Other chat", workspaceId: "ws", revision: 1 }],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: [
      { id, version: "1", permissions: [], provider: { id, name: "Codex" } },
    ],
  };
  const sent: Submission[] = [];
  const release = Promise.withResolvers<void>();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  let created = 0;
  async function bridge(method: string, payload: object) {
    if (method === "network.list") return { configured: false, peers: [] };
    if (method === "state.snapshot") return state;
    if (method !== "plugin.call") return [];
    const rpc = payload as { method: string; params: Submission };
    if (rpc.method === "getProvider") return { providerId: id, revision: 0 };
    if (rpc.method === "preferences") return { model: "", revision: 0 };
    if (rpc.method === "check") return { models: [] };
    if (rpc.method === "chat") {
      created++;
      await release.promise;
      const chat = { id: "new", title: "Work", workspaceId: "ws", revision: 1 };
      state.chats.push(chat);
      state.cursor++;
      return chat;
    }
    if (rpc.method === "send") {
      sent.push(rpc.params);
      return { id: "turn", chatId: "new" };
    }
    return [];
  }
  try {
    await connect(page, bridge);
    await connect(other, bridge);
    await page.getByRole("button", { name: "New chat in Atlas" }).click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    await page.getByRole("button", { name: "Read only" }).click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    await page.getByRole("button", { name: "Allow for all chats" }).click();
    const send = page.getByRole("button", { name: "Send message" });
    await input.fill("Check deployment");
    await send.click();
    await expect.poll(() => created).toBe(1);
    await other.getByRole("button", { name: "Full access" }).click();
    await other.getByRole("menuitemradio", { name: /Read only/ }).click();
    await page.getByRole("button", { name: "Read only" }).waitFor();
    release.resolve();
    await page.getByText(/Permissions changed/).waitFor();
    expect(await input.inputValue()).toBe("Check deployment");
    expect(sent).toHaveLength(0);
    await send.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ chatId: "new", permission: "read-only" });
    expect(created).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await browser.close();
  }
}, 30000);

test("the composer queues follow-ups while another chat holds the only execution slot", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  try {
    await core.useEchoFixture();
    await core.plugin("inf.concurrency-limit", "configure", {
      limit: 1,
      expectedRevision: 0,
    });
    const first = await core.open("Busy");
    const busy = await core.conversation("send", {
      chatId: first.chat.id,
      providerId: "inf.provider-test",
      operationId: crypto.randomUUID(),
      text: "/wait",
    });
    const { chat } = await core.open("Waiting");
    const page = browser.pages()[0];
    await connect(page, core.call);
    await page.getByRole("heading", { name: "Waiting", exact: true }).waitFor();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("First pending");
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    const queue = page.getByRole("group", { name: "Queued messages" });
    await queue.getByText("First pending", { exact: true }).waitFor();
    await input.fill("Second pending");
    await page
      .getByRole("button", { name: "Queue message", exact: true })
      .click();
    await queue.getByText("Second pending", { exact: true }).waitFor();
    expect(
      await core.conversation("queued", { chatId: chat.id }),
    ).toMatchObject([
      { text: "First pending", paused: false },
      { text: "Second pending", paused: false },
    ]);
    await core.call("turns.cancel", { turnId: busy.id });
    await page.getByText("Echo: Second pending", { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);

test("the local Core resumes a paused queue and stores a note with an attachment", async () => {
  const { browser, connect, errors, home } = await desktopHarness();
  const core = await withNotebook();
  const page = browser.pages()[0];
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    await core.useEchoFixture();
    const { chat } = await core.open("Local check");
    await connect(page, core.call);
    await button("Switch computer · This computer").waitFor();
    await input.fill("/wait");
    await input.press("Enter");
    await button("Stop").waitFor();
    await input.fill("After pause");
    await button("Queue message").click();
    await button("Remove from queue").waitFor();
    await button("Stop").click();
    await page.getByText(/Queue paused/).waitFor();
    expect(await core.conversation("queued", { chatId: chat.id })).toHaveLength(
      1,
    );
    await input.fill("Resume now");
    await input.press("Enter");
    await page.getByText("Echo: After pause", { exact: true }).waitFor();
    await button("Stop").waitFor({ state: "detached" });
    await button("Model and reasoning").click();
    await button("More actions").click();
    await page.getByRole("menuitem", { name: "No assistant" }).click();
    await page.locator('[data-chat-model][title*="No assistant"]').waitFor();
    await input.fill("A private note");
    await page.getByLabel("Choose attachments").setInputFiles({
      name: "memo.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("note body"),
    });
    await button("Preview memo.txt").waitFor();
    await button("Send message").click();
    await button("Preview memo.txt").waitFor({ state: "detached" });
    const { turns } = await core.call("state.snapshot");
    const note = turns.at(-1);
    expect(note.providerId).toBe("inf.provider-notes");
    expect(
      (await core.conversation("attachments", { turnId: note.id }))[0].data,
    ).toBe(Buffer.from("note body").toString("base64"));
    expect(errors).toEqual([]);
  } catch (reason) {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({ path: join(home, "failure.png") });
    console.log("Core browser diagnostics", home, errors);
    throw reason;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("first send survives a lost create receipt and a failed send without creating another chat", async () => {
  const { browser, connect, errors, home } = await desktopHarness();
  const page = browser.pages()[0];
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const id = "inf.provider-acp";
  const state: Snapshot = {
    identity: { networkId: "n", nodeId: "owner", deviceId: "Mac" },
    projects: [{ id: "repo", path: "/Atlas", name: "Atlas" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/Atlas" }],
    chats: [
      {
        id: "previous",
        title: "Original chat",
        workspaceId: "ws",
        revision: 1,
      },
    ],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: [
      { id, version: "1", permissions: [], provider: { id, name: "ACP" } },
    ],
  };
  const created = {
    id: "created",
    title: "New draft",
    workspaceId: "ws",
    revision: 1,
  };
  const creates: string[] = [];
  const sent: (Submission & { chatId: string })[] = [];
  let writes = 0;
  try {
    await connect(page, async (method, payload) => {
      if (method === "network.list") return { configured: false, peers: [] };
      if (method === "events.list") return [];
      if (method === "state.snapshot") return state;
      if (method !== "plugin.call") return [];
      const rpc = payload as {
        plugin: string;
        method: string;
        params: Submission & { chatId: string };
      };
      switch (rpc.method) {
        case "getProvider":
          return { providerId: id, revision: 0 };
        case "setProvider":
          writes++;
          return { revision: 1 };
        case "queued":
          return [];
        case "catalog":
          return {
            models: [
              {
                id: "local",
                name: "Local",
                default: true,
                sessionOptions: [
                  { id: "think", name: "Thinking", currentValue: false },
                ],
              },
            ],
            commands: [
              { name: "/diagnose", description: "Inspect a service" },
              { name: "/attach", description: "duplicate" },
            ],
          };
        case "chat":
          creates.push(rpc.params.operationId);
          if (creates.length === 1) {
            state.chats.push(created);
            state.cursor++;
            throw Error("outcome_unknown");
          }
          return created;
        case "send": {
          sent.push(rpc.params);
          if (sent.length === 1) throw Error("Transport rejected request");
          const turn: Turn = {
            id: "sent",
            chatId: created.id,
            providerId: id,
            status: "completed",
          };
          state.turns.push(turn);
          state.messages.push({
            id: "message",
            chatId: created.id,
            turnId: turn.id,
            text: rpc.params.text,
            role: "user",
          });
          state.cursor++;
          return turn;
        }
      }
      return [];
    });
    await input.fill("Keep existing text");
    await button("New chat in Atlas").click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    expect(await input.inputValue()).toBe("");
    await input.fill("/diag");
    await page.getByRole("button", { name: /Inspect a service/ }).click();
    expect(await input.inputValue()).toBe("/diagnose ");
    await button("Model and reasoning").click();
    await page.getByRole("combobox", { name: "Thinking", exact: true }).click();
    await page.getByRole("option", { name: "On", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox").waitFor({ state: "hidden" });
    expect(creates).toHaveLength(0);
    expect(writes).toBe(0);
    await button("Send message").click();
    await button("I checked").waitFor();
    expect(sent).toHaveLength(0);
    expect(await button("Send message").isDisabled()).toBe(true);
    await button("I checked").click();
    await button("Send message").click();
    await page
      .getByText("Transport rejected request", { exact: false })
      .waitFor();
    expect(creates).toHaveLength(2);
    expect(creates[0]).toBe(creates[1]);
    expect(sent[0]).toMatchObject({
      operationId: creates[0],
      chatId: "created",
      sessionOptions: { think: true },
    });
    await input.fill("Edited after failure");
    await input.press("Enter");
    await page.getByText("Edited after failure", { exact: true }).waitFor();
    expect(sent[1]).toMatchObject({
      chatId: "created",
      text: "Edited after failure",
    });
    expect(creates).toHaveLength(2);
    expect(sent[1].operationId).not.toBe(sent[0].operationId);
    await button("Original chat").click();
    expect(await input.inputValue()).toBe("Keep existing text");
    expect(errors).toEqual([]);
  } catch (e) {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({ path: join(home, "failure.png") });
    if (process.env.INF_UI_EVIDENCE)
      console.log("New draft evidence", home, errors);
    throw e;
  } finally {
    await browser.close();
  }
}, 45000);

test("desktop and mobile pickers hide disabled and unconfigured providers without rerouting a draft", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const provider = "inf.provider-codex";
  const config = [
    { id: provider, name: "Codex", configured: false, enabled: true },
    { id: "inf.provider-acp", name: "ACP", configured: true, enabled: false },
    {
      id: "inf.provider-claude",
      name: "Claude Code",
      configured: false,
      enabled: false,
    },
    {
      id: "inf.provider-notes",
      name: "No assistant",
      configured: true,
      enabled: true,
    },
  ];
  const state: Snapshot = {
    identity: { nodeId: "local", deviceId: "Desktop", networkId: "network" },
    projects: [{ id: "repo", path: "/repo", name: "Atlas" }],
    workspaces: [{ id: "ws", path: "/repo", projectId: "repo" }],
    chats: [
      { id: "chat", workspaceId: "ws", title: "Private plan", revision: 1 },
    ],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: config.map(({ id, name, configured, enabled }) => ({
      id,
      version: "1",
      permissions: [],
      provider: { id, name },
      configured,
      enabled,
    })),
  };
  const accessed: string[] = [];
  let preference = provider;
  const sends: string[] = [];
  try {
    await connect(page, async (method, payload) => {
      if (method === "network.list")
        return { configured: false, owner: true, peers: [], ...state.identity };
      if (method === "state.snapshot") return state;
      if (method === "events.list")
        return (payload as { after: number }).after < state.cursor
          ? [{ seq: state.cursor }]
          : [];
      if (method !== "plugin.call") return [];
      const rpc = payload as {
        plugin: string;
        method: string;
        params: { providerId: string };
      };
      if (rpc.plugin.startsWith("inf.provider-")) {
        accessed.push(rpc.plugin);
        if (rpc.method === "preferences") return { model: "", revision: 0 };
        return { models: [] };
      }
      if (rpc.method === "getProvider")
        return { providerId: preference, revision: 0 };
      if (rpc.method === "setProvider") {
        preference = rpc.params.providerId;
        state.cursor++;
        return { revision: 1 };
      }
      if (rpc.method === "send") sends.push(rpc.params.providerId);
      return [];
    });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const selector = page.locator("[data-chat-model]");
    await page.getByText(/Provider unavailable/).waitFor();
    await input.fill("Keep private");
    await input.press("Enter");
    expect(await button("Send message").isDisabled()).toBe(true);
    for (const width of [1150, 390]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.getByLabel("Chat provider").count()).toBe(0);
      await button("Model and reasoning").click();
      await button("Manage providers").waitFor();
      await button("Continue without an assistant").waitFor();
      for (const row of config.slice(0, 3))
        expect(await button(`Show models for ${row.name}`).count()).toBe(0);
      await page.getByRole("searchbox").fill("Codex");
      expect(await page.locator("[data-model-position]").count()).toBe(0);
      await page.keyboard.press("Escape");
      await page.getByRole("searchbox").waitFor({ state: "hidden" });
    }
    expect(accessed).toEqual([]);
    expect(sends).toEqual([]);
    expect(preference).toBe(provider);
    Object.assign(state.plugins[0], { configured: true });
    state.cursor++;
    await selector.filter({ hasText: "Codex" }).waitFor();
    await page.locator('button[aria-label="Send message"]:enabled').waitFor();
    await selector.click();
    await button("Show models for Codex").waitFor();
    expect(await button("Show models for ACP").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox").waitFor({ state: "hidden" });
    Object.assign(state.plugins[0], { enabled: false });
    state.cursor++;
    await page.getByText(/Provider unavailable/).waitFor();
    expect(await input.inputValue()).toBe("Keep private");
    expect(await button("Send message").isDisabled()).toBe(true);
    await selector.click();
    await button("Continue without an assistant").click();
    await page.locator('button[aria-label="Send message"]:enabled').waitFor();
    expect(preference).toBe("inf.provider-notes");
    expect(await input.inputValue()).toBe("Keep private");
    expect(sends).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("large files upload independently, survive cancellation, and open one at a time", async () => {
  const { browser, connect, errors, home } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const hold = Promise.withResolvers<void>();
  const fileLength = 2 * 1024 * 1024 + 57;
  const reads: number[] = [];
  let first = true;
  let submissions = 0;
  try {
    await core.useEchoFixture();
    await core.open("Uploads");
    await connect(page, async (method, params) => {
      const call = params as {
        method: string;
        plugin: string;
        params: {
          index: number;
          data: string;
          attachments?: { uploadId: string; data?: unknown }[];
        };
      };
      if (method !== "plugin.call" || call.plugin !== "inf.conversation")
        return core.call(method, params);
      if (call.method === "stageAttachment") {
        expect(call.params.data.length).toBeLessThanOrEqual(1024 * 1024);
        const result = await core.call(method, params);
        if (first) {
          first = false;
          await hold.promise;
        }
        return result;
      }
      if (call.method === "send") {
        submissions++;
        expect(
          call.params.attachments?.every((file) => file.uploadId && !file.data),
        ).toBe(true);
      }
      if (call.method === "attachments") reads.push(call.params.index);
      return core.call(method, params);
    });
    await input.fill("Проверь оба файла");
    const drop = (size: number, count: number) =>
      page.evaluate(
        ({ size, count }) => {
          const transfer = new DataTransfer();
          for (let index = 0; index < count; index++) {
            const data = new Uint8Array(size).fill(65 + index);
            transfer.items.add(
              new File([data], "data-" + index + ".txt", {
                type: "text/plain",
              }),
            );
          }
          document.body.dispatchEvent(
            new DragEvent("drop", {
              dataTransfer: transfer,
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        { size, count },
      );
    await drop(35 * 1024 * 1024 + 1, 1);
    await page.getByText("Each file can be up to 35 MB.").waitFor();
    await drop(fileLength, 2);
    await button("Preview data-1.txt").waitFor();
    // Use a real, incompressible image large enough to exercise Blob
    // thumbnails without placing the original in the bridge or storage.
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1024;
      const context = canvas.getContext("2d");
      if (!context) throw Error("Canvas is unavailable");
      const pixels = context.createImageData(1024, 1024);
      for (let start = 0; start < pixels.data.length; start += 65536)
        crypto.getRandomValues(pixels.data.subarray(start, start + 65536));
      context.putImageData(pixels, 0, 0);
      const image = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve),
      );
      if (!image || image.size <= 2 * 1024 * 1024)
        throw Error("Expected a large PNG");
      const transfer = new DataTransfer();
      transfer.items.add(new File([image], "shot.png", { type: "image/png" }));
      document.body.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await button("Preview shot.png").locator("img").waitFor();
    const before = await input.inputValue();
    await button("Send message").click();
    await expect.poll(() => first).toBe(false);
    await button("Cancel upload").click();
    hold.resolve();
    await button("Cancel upload").waitFor({ state: "detached" });
    expect(await input.inputValue()).toBe(before);
    expect(submissions).toBe(0);
    expect(await button("Preview data-0.txt").isVisible()).toBe(true);
    await button("Send message").click();
    await button("data-1.txt").waitFor({ timeout: 60000 });
    const sentImage = button("shot.png").locator("img");
    await sentImage.waitFor();
    expect(
      await sentImage.evaluate(async (element) => {
        const image = element as HTMLImageElement;
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBe(144);
    expect(await input.inputValue()).toBe("");
    expect(submissions).toBe(1);
    expect(reads.length).toBe(0);
    await button("data-1.txt").click();
    const dialog = page.getByRole("dialog", { name: "data-1.txt" });
    await dialog.waitFor({ timeout: 30000 });
    expect((await dialog.locator("pre").textContent())?.length).toBe(100_000);
    expect(
      (await dialog.locator("pre").textContent())?.startsWith("BBBB"),
    ).toBe(true);
    expect(reads.length).toBeGreaterThan(1);
    expect(reads.every((index) => index === 1)).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const previousReads = reads.length;
    await button("shot.png").click();
    await button("Zoom in").waitFor();
    expect(reads.length).toBeGreaterThan(previousReads);
    expect(reads.slice(previousReads).every((index) => index === 2)).toBe(true);
    await page.keyboard.press("Escape");
    await button("Zoom in").waitFor({ state: "detached" });
    await button("Retry in composer").last().click();
    await button("Preview data-1.txt").waitFor({ timeout: 30000 });
    expect(await button("Preview data-0.txt").isVisible()).toBe(true);
    await button("Preview shot.png").locator("img").waitFor();
    expect((await input.inputValue()).trim()).toBe(before.trim());
    await page.reload();
    await page
      .getByText("Draft text restored. Please attach the files again.")
      .waitFor();
    expect((await input.inputValue()).trim()).toBe("Проверь оба файла");
    expect(await button("Preview data-0.txt").count()).toBe(0);
    expect(submissions).toBe(1);
    expect(errors).toEqual([]);
  } catch (error) {
    console.log(
      "Attachment test",
      home,
      errors,
      await page.getByRole("alert").allTextContents(),
    );
    await page.screenshot({ path: join(home, "attachment-test.png") });
    throw error;
  } finally {
    hold.resolve();
    await browser.close();
    await core.stop();
  }
}, 90000);
