import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("the prompt menu and context meter animate in both directions and respect reduced motion", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const page = browser.pages()[0];
  const id = "inf.provider-notes";
  const state: Snapshot = {
    identity: { nodeId: "local", deviceId: "Desktop", networkId: "network" },
    projects: [{ id: "repo", path: "/repo", name: "Atlas" }],
    workspaces: [{ id: "ws", path: "/repo", projectId: "repo" }],
    chats: [
      {
        id: "chat",
        workspaceId: "ws",
        title: "Review the changes",
        revision: 1,
      },
    ],
    messages: [],
    turns: [
      {
        id: "completed",
        providerId: id,
        chatId: "chat",
        status: "completed",
        usage: { used: 8460, limit: 10000 },
      },
    ],
    cursor: 1,
    plugins: [
      {
        id,
        version: "1",
        permissions: [],
        provider: { id, name: "No assistant" },
      },
    ],
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const plus = button("Add attachment");
  const meter = button("85% context used");
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({ path: join(home, `${name}.png`) });
  const frames: Record<string, unknown> = {};
  // Sample the rendered transform, not the declared easing constant. Trigger
  // inside the browser so a slow Playwright round-trip cannot miss the motion.
  async function sample(
    target: "plus" | "open" | "close",
    label: string,
    ms: number,
  ) {
    const series = await page.evaluate(
      async ({ target, ms }) => {
        const add = 'button[data-slot="prompt-add"]';
        const closed = '[data-context-meter] button[aria-expanded="false"]';
        const opened = '[data-context-meter] button[aria-expanded="true"]';
        const trigger = document.querySelector<HTMLButtonElement>(
          target === "plus" ? add : target === "open" ? closed : opened,
        );
        if (!trigger) throw Error("Missing control");
        trigger.focus({ preventScroll: true });
        trigger.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            detail: 1,
            cancelable: true,
          }),
        );
        const start = performance.now();
        const points = [];
        do {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          const menu = document.querySelector<HTMLElement>("[data-menu-panel]");
          const panel =
            document.querySelector(opened)?.parentElement?.parentElement;
          const pill = document.querySelector(closed);
          const icon = document.querySelector(`${add} span`);
          const matrix = icon
            ? new DOMMatrix(getComputedStyle(icon).transform)
            : undefined;
          const width =
            panel?.getBoundingClientRect().width ??
            pill?.getBoundingClientRect().width ??
            0;
          points.push({
            elapsed: Math.round(performance.now() - start),
            width: Math.round(width),
            rotation: matrix
              ? Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI)
              : 0,
            menuScale: menu
              ? Number(
                  new DOMMatrix(getComputedStyle(menu).transform).a.toFixed(3),
                )
              : null,
            menuOpacity: menu
              ? Number(Number(getComputedStyle(menu).opacity).toFixed(3))
              : null,
          });
        } while (performance.now() - start < ms);
        return points;
      },
      { target, ms },
    );
    frames[label] = series;
    return series;
  }
  try {
    await page.emulateMedia({
      colorScheme: "dark",
      reducedMotion: "no-preference",
    });
    await connect(page, async (method, payload) => {
      if (method === "network.list")
        return { configured: false, owner: true, peers: [], ...state.identity };
      if (method === "state.snapshot") return state;
      if (method === "events.list")
        return (payload as { after: number }).after < state.cursor
          ? [{ seq: state.cursor }]
          : [];
      if (
        method === "plugin.call" &&
        (payload as { method: string }).method === "getProvider"
      )
        return { providerId: id, revision: 0 };
      return [];
    });
    for (const width of [1150, 320]) {
      await page.setViewportSize({ width, height: 780 });
      await plus.waitFor();
      // Wait for the responsive layout to move the meter to its new host.
      await page
        .locator(
          width === 320
            ? "[data-chat-composer] [data-context-meter]"
            : ".workspace-status [data-context-meter]",
        )
        .waitFor();
      const closedWidth = (await meter.boundingBox())?.width;
      if (width === 320) expect(closedWidth).toBe(32);
      else expect(closedWidth).toBeGreaterThan(48);
      const opening = await sample("plus", `plus-in-${width}`, 460);
      expect(opening.some((row) => row.rotation > 0 && row.rotation < 45)).toBe(
        true,
      );
      expect(opening.at(-1)?.rotation).toBe(45);
      expect(
        opening.some((row) => row.menuScale !== null && row.menuScale < 1),
      ).toBe(true);
      const menu = page.getByRole("menu", { name: "Add attachment" });
      await menu
        .getByRole("menuitem", { name: /Attach images and files/ })
        .hover();
      await menu
        .getByRole("menuitem", { name: /Insert text from a file/ })
        .hover();
      await page.waitForFunction(() => {
        const row = document.querySelector(
          "[data-menu-panel] [data-highlighted]",
        );
        const highlight = row?.querySelector(".absolute");
        return (
          row?.textContent?.includes("Edit the text") &&
          highlight &&
          Math.abs(
            highlight.getBoundingClientRect().top -
              row.getBoundingClientRect().top,
          ) < 1
        );
      });
      await shot(`plus-${width}`);
      const closing = await sample("plus", `plus-out-${width}`, 460);
      expect(
        closing.some((row) => row.menuOpacity !== null && row.menuOpacity < 1),
      ).toBe(true);
      expect(closing.some((row) => row.rotation > 0 && row.rotation < 45)).toBe(
        true,
      );
      expect(closing.at(-1)?.rotation).toBe(0);
      await menu.waitFor({ state: "detached" });
      const grow = await sample("open", `context-in-${width}`, 760);
      expect(grow.some((row) => row.width > 40 && row.width < 270)).toBe(true);
      const header = button("Hide context breakdown");
      await header.waitFor();
      await page.getByText("The context window is nearly full.").waitFor();
      await page.getByText("Free", { exact: true }).waitFor();
      expect(
        await header.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.x >= 0 && box.right <= innerWidth;
        }),
      ).toBe(true);
      if (width > 768) {
        const panel = page.locator("[data-meter-panel]");
        expect(
          await panel.evaluate((node) => {
            const card = node.getBoundingClientRect();
            const content = node.querySelector("p")?.getBoundingClientRect();
            const footer = node
              .querySelector("button")
              ?.getBoundingClientRect();
            return (
              !!content &&
              !!footer &&
              content.left - card.left >= 16 &&
              content.top - card.top >= 16 &&
              footer.height >= 36 &&
              innerHeight - card.bottom >= 6
            );
          }),
        ).toBeTrue();
      }
      await shot(`context-${width}`);
      const fold = await sample("close", `context-out-${width}`, 600);
      expect(fold.some((row) => row.width > 40 && row.width < 270)).toBe(true);
      expect(fold.at(-1)?.width).toBe(Math.round(closedWidth ?? 0));
      await meter.waitFor();
    }
    await plus.press("ArrowDown");
    await page.locator('[role="menuitem"]:focus').waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await page.waitForFunction(
      () => document.activeElement?.tagName === "TEXTAREA",
    );
    expect(await input.inputValue()).toBe("/");
    await page.getByRole("group", { name: "Message actions" }).waitFor();
    await shot("commands");
    await input.press("Escape");
    await input.fill("");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await plus.waitFor();
    await meter.waitFor();
    const still = await sample("plus", "plus-reduced", 250);
    expect(still.some((row) => row.rotation > 0 && row.rotation < 45)).toBe(
      false,
    );
    expect(
      still.some((row) => row.menuScale !== null && row.menuScale !== 1),
    ).toBe(false);
    await page.keyboard.press("Escape");
    await page.locator("[data-menu-panel]").waitFor({ state: "detached" });
    const plain = await sample("open", "context-reduced", 330);
    expect(plain.some((row) => row.width > 40 && row.width < 270)).toBe(false);
    await page.keyboard.press("Escape");
    await meter.waitFor();
    await meter.press("Enter");
    await page
      .locator('[data-context-meter] button[aria-expanded="true"]:focus')
      .waitFor();
    await page.keyboard.press("Escape");
    await page
      .locator('[data-context-meter] button[aria-expanded="false"]:focus')
      .waitFor();
    state.turns[0].usage = { used: 8192, limit: 0 };
    state.cursor++;
    await page.getByRole("button", { name: /Context · 8.192 tokens/ }).click();
    await page
      .getByRole("dialog", { name: /Context · 8.192 tokens/ })
      .waitFor();
    expect(errors).toEqual([]);
  } catch (reason) {
    await shot("failed");
    console.info(errors);
    throw reason;
  } finally {
    await Bun.write(join(home, "frames.json"), JSON.stringify(frames));
    if (process.env.INF_UI_EVIDENCE)
      console.info("Prompt and context animation evidence", home);
    await browser.close();
  }
}, 40000);

test("the historical editor keeps typed text, queues concurrent attachment reads, preserves computer permissions and adapts to a narrow pane", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const page = browser.pages()[0];
  const id = "inf.provider-codex";
  const path = `/Users/demo/Library/Application Support/${"atlas-".repeat(12)}/scratch`;
  const state: Snapshot = {
    identity: { nodeId: "local", deviceId: "Mac", networkId: "network" },
    projects: [{ id: "repo", path, name: "Atlas" }],
    workspaces: [{ id: "ws", path, projectId: "repo" }],
    chats: [
      {
        id: "chat",
        workspaceId: "ws",
        title: "Review the changes",
        revision: 1,
      },
    ],
    messages: [],
    turns: [],
    cursor: 1,
    plugins: [
      {
        id,
        version: "1",
        permissions: [],
        provider: { id, name: "Codex" },
      },
    ],
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const screenshot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `${name}.png`),
      animations: "disabled",
    });
  const labels = () =>
    page
      .locator('[aria-label="Attachments"] button[title]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("title")));
  try {
    await connect(page, async (method, payload) => {
      if (method === "network.list")
        return { configured: false, owner: true, peers: [], ...state.identity };
      if (method === "state.snapshot") return state;
      if (method === "events.list") return [];
      if (method === "plugin.call") {
        switch ((payload as { method: string }).method) {
          case "getProvider":
            return { providerId: id, revision: 0 };
          case "preferences":
            return { model: "demo", revision: 1 };
          case "check":
            return {
              connected: true,
              signedIn: true,
              models: [
                {
                  id: "demo",
                  name: "Demo",
                  default: true,
                  supportedEfforts: ["low", "high"],
                },
              ],
            };
        }
      }
      return [];
    });
    await button("Read only").click();
    await page.getByRole("menuitemradio", { name: /Full access/ }).click();
    const approval = page.getByRole("dialog", {
      name: "Give Codex full access?",
    });
    await approval.getByRole("button", { name: "Allow for all chats" }).click();
    await approval.waitFor({ state: "hidden" });
    await button("Full access").waitFor();
    await button("Model and reasoning").click();
    const slider = page.getByRole("slider", { name: "Reasoning effort" });
    await slider.press("End");
    await expect.poll(() => slider.inputValue()).toBe("2");
    expect(await approval.count()).toBe(0);
    await page.keyboard.press("Escape");
    await button("Full access").waitFor();
    await input.fill("Keep");
    await button("New chat in Atlas").click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    await button("Full access").waitFor();
    await button("Review the changes").click();
    await button("Full access").waitFor();
    expect(await input.inputValue()).toBe("Keep");
    await button("Full access").click();
    await page.getByRole("menuitemradio", { name: /Workspace write/ }).click();
    await button("New chat in Atlas").click();
    await button("Workspace write").waitFor();
    await button("Review the changes").click();
    await button("Workspace write").waitFor();
    await button("Working folder · Atlas · Mac").click();
    await page.getByText("Working folder on Mac", { exact: true }).waitFor();
    const folder = page.getByRole("dialog", { name: "Atlas" });
    const location = folder.locator("code");
    expect(await location.textContent()).toBe(path);
    expect(
      await location.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.folder = text;
          },
        },
      });
    });
    await button("Copy path").click();
    await button("Path copied").waitFor();
    expect(
      await page.evaluate(() => document.documentElement.dataset.folder),
    ).toBe(path);
    await page.keyboard.press("Escape");
    await input.focus();
    await input.evaluate((el) => {
      for (const name of ["first.txt", "second.txt"]) {
        const clip = new DataTransfer();
        const file = new File([name], name, { type: "text/plain" });
        if (name === "first.txt") {
          const load = file.arrayBuffer.bind(file);
          file.arrayBuffer = async () => {
            await new Promise<void>((resolve) =>
              window.addEventListener("releaseReader", () => resolve(), {
                once: true,
              }),
            );
            return load();
          };
        }
        clip.items.add(file);
        el.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: clip,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });
    await page.getByText("Preparing attachments…").waitFor();
    expect(await button("Send message").isDisabled()).toBe(true);
    await input.fill("Keep typing while loading");
    await page.evaluate(() => window.dispatchEvent(new Event("releaseReader")));
    await button("Preview second.txt").waitFor();
    expect(await input.inputValue()).toBe(
      "Keep typing while loading [File #1] [File #2] ",
    );
    expect(await labels()).toEqual(["first.txt", "second.txt"]);
    await input.evaluate((el) => {
      const field = el as HTMLTextAreaElement;
      const start = field.value.indexOf("[File #1]");
      field.setSelectionRange(start, start + "[File #1]".length);
    });
    await page.getByLabel("Choose attachments").setInputFiles({
      name: "replacement.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Replacement"),
    });
    await button("Preview replacement.txt").waitFor();
    expect(await labels()).toEqual(["replacement.txt", "second.txt"]);
    await screenshot("attachments");
    await page.setViewportSize({ width: 320, height: 680 });
    await screenshot("attachments-320");
    await button("Working folder · Atlas · Mac").click();
    await expect.poll(async () => (await folder.boundingBox())?.x).toBe(12);
    expect((await folder.boundingBox())?.width).toBe(296);
    expect(await location.textContent()).toBe(path);
    expect(
      await location.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.keyboard.press("Escape");
    expect(await input.evaluate((el) => el.clientHeight)).toBeGreaterThan(36);
    await input.press("ControlOrMeta+a");
    await input.press("Backspace");
    await button("Preview second.txt").waitFor({ state: "detached" });
    expect(await input.inputValue()).toBe("");
    await input.fill("One\n".repeat(12));
    expect(await input.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(
      156,
    );
    await page.setViewportSize({ width: 1200, height: 800 });
    await button("New chat in Atlas").click();
    await page.getByPlaceholder("Start a new chat…").waitFor();
    await screenshot("empty");
    await button("Choose a project on Mac. Current selection is Atlas").click();
    await page.getByRole("menuitemradio", { name: "No project" }).click();
    await button(
      "Choose a project on Mac. Current selection is No project",
    ).waitFor();
    expect(await input.inputValue()).toBe("");
    expect(errors).toEqual([]);
  } catch (reason) {
    await screenshot("failure");
    console.info(errors);
    throw reason;
  } finally {
    if (process.env.INF_UI_EVIDENCE)
      console.info("Attachment and layout evidence", home);
    await browser.close();
  }
}, 25000);
