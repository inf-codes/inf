import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("Archive expands in place alongside active chats and shares their search and actions", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const nav = page.getByRole("navigation", { name: "Projects and chats" });
  const archive = nav.getByRole("region", { name: "Archived chats" });
  const button = (name: string) =>
    nav.getByRole("button", { name, exact: true });
  const toggle = button("Archive");
  const first = button("Task 8");
  const archiveChat = (chat: { id: string; revision: number }) =>
    core.conversation("update", {
      chatId: chat.id,
      expectedRevision: chat.revision,
      archived: true,
    });
  try {
    await core.useEchoFixture();
    const { workspace } = await core.open("Current work");
    const add = (title: string) =>
      core.plugin("inf.projects", "chat", { workspaceId: workspace.id, title });
    for (let i = 1; i <= 8; i++) {
      await add(`Task ${i}`);
      await archiveChat(await add(`Past task ${i}`));
    }
    const parent = await add("Past release");
    const child = await core.conversation("subchat", {
      chatId: parent.id,
      workspaceId: workspace.id,
      operationId: "release-subchat",
    });
    const renamed = await core.conversation("rename", {
      chatId: child.id,
      expectedRevision: child.revision,
      title: "Archived notes",
    });
    await archiveChat(renamed);
    await archiveChat(parent);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.addInitScript(() =>
      localStorage.setItem("inf.chat-list.grouping", "active"),
    );
    await connect(page, core.call);
    await first.click();
    await nav.locator('[aria-current="page"]').waitFor();
    await toggle.getByText("(10)").waitFor();
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await button("Past release").count()).toBe(0);
    const position = () =>
      first.evaluate((el) => el.getBoundingClientRect().top);
    const offset = await position();
    await toggle.click();
    await button("Past release").waitFor();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await first.getAttribute("aria-current")).toBe("page");
    expect(await position()).toBeCloseTo(offset);
    expect(await button("Sort chats").count()).toBe(1);
    expect(await archive.locator("[data-chat-result]").count()).toBe(10);
    expect(await archive.locator('[data-chat-depth="1"]').count()).toBe(1);
    const region = await archive.boundingBox();
    expect(region?.height).toBeLessThan(400);
    expect(region?.height).toBeGreaterThan(180);
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Inline archive", home);
      await nav.screenshot({
        path: join(home, "archive.png"),
        animations: "disabled",
      });
    }
    // Both long lists can scroll independently.
    await button("Past task 1").scrollIntoViewIfNeeded();
    expect(await position()).toBeCloseTo(offset);
    await button("Subchats of Past release").click();
    await button("Archived notes").waitFor({ state: "hidden" });
    await page.keyboard.press("ControlOrMeta+k");
    const search = nav.getByRole("searchbox", { name: "Search chats" });
    await search.fill("notes");
    await toggle.getByText("(1)").waitFor();
    await button("Archived notes").waitFor();
    await search.press("Enter");
    await page
      .getByRole("heading", { name: "Archived notes", level: 1 })
      .waitFor();
    await search.press("Escape");
    await archive
      .locator('[data-chat-depth="1"] [aria-current="page"]')
      .waitFor();
    // With the archive collapsed the two footer dividers form one rule.
    await toggle.click();
    const restore = page.locator("[data-chat-restore]");
    await restore.waitFor();
    await expect
      .poll(async () => (await archive.boundingBox())?.y)
      .toBe((await restore.boundingBox())?.y);
    await toggle.click();
    await button("Archived notes").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Restore" }).click();
    await toggle.getByText("(9)").waitFor();
    expect(await archive.locator('[aria-label="Archived notes"]').count()).toBe(
      0,
    );
    await toggle.click();
    await button("Past release").waitFor({ state: "hidden" });
    await button("Archived notes").waitFor();
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 35000);

test("phone archive respects the project filter and toggles independently of active groups", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const projects = ["Orbit", "Lunar"].map((name) => ({
    id: name,
    name,
    path: `/${name}`,
  }));
  const state = {
    identity: { deviceId: "desktop", nodeId: "desktop", networkId: "n" },
    projects,
    workspaces: projects.map(({ id, path }) => ({ id, projectId: id, path })),
    chats: [
      { id: "c", workspaceId: "Orbit", title: "Current task", revision: 1 },
      {
        id: "a",
        workspaceId: "Orbit",
        title: "Previous release",
        revision: 1,
        archived: true,
      },
      {
        id: "b",
        workspaceId: "Lunar",
        title: "Another project",
        revision: 1,
        archived: true,
      },
    ],
    messages: [],
    turns: [],
    plugins: [],
    cursor: 1,
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const request = params as { method: string };
      if (request.method === "state.snapshot") return state;
      if (request.method === "views.list") return { views: [] };
      return [];
    });
    await button("Chats").tap();
    const toggle = button("Archive");
    await toggle.getByText("(2)").waitFor();
    await button("All projects, Chat filters").tap();
    await page.getByLabel("Filter by project", { exact: true }).tap();
    await page.getByRole("option", { name: "Orbit", exact: true }).tap();
    await button("Close filters").tap();
    await toggle.getByText("(1)").waitFor();
    await toggle.tap();
    await button("Previous release").waitFor();
    expect(await button("Another project").count()).toBe(0);
    expect(await button("Current task").isVisible()).toBe(true);
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Inline archive phone", home);
      await page.screenshot({
        path: join(home, "archive-phone.png"),
        animations: "disabled",
      });
    }
    await button("Active").tap();
    await button("Current task").waitFor({ state: "hidden" });
    await toggle.tap();
    await toggle.tap();
    expect(await button("Active").getAttribute("aria-expanded")).toBe("false");
    expect(await button("Previous release").isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
