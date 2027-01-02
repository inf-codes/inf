import { expect, test } from "bun:test";
import { join } from "node:path";
import { newProfile, start, target } from "../../../apps/core/tests/harness";
import { desktopHarness, startRelay } from "./browser";

test("sidebar groups chats across nodes, preserves history, manages filtered rows and resizes", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const relay = startRelay();
  const url = new TextDecoder()
    .decode((await relay.stdout.getReader().read()).value)
    .trim();
  const desk = newProfile(),
    laptop = newProfile();
  const provision = Bun.spawnSync([
    join(
      target,
      "debug",
      process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
    ),
    "provision",
    url,
    `node:desk=${desk}`,
    `node:laptop=${laptop}`,
  ]);
  const a = start(desk),
    b = start(laptop);
  const page = browser.pages()[0];
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `sidebar-${name}.png`),
      animations: "disabled",
    });
  try {
    expect(provision.exitCode).toBe(0);
    await a.useEchoFixture();
    const { workspace } = await a.open("Search across projects");
    await b.open("Build for macOS");
    for (const title of [
      "Keyboard shortcuts",
      "Migrate to SQLite",
      "Sync saved filters",
      "Mobile navigation",
    ])
      await a.plugin("inf.projects", "chat", {
        workspaceId: workspace.id,
        title,
      });
    await connect(page, a.call);
    await page.emulateMedia({ colorScheme: "dark" });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const menu = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    const header = page.locator("main > header");
    const search = page.getByLabel("Search chats");
    await button("Build for macOS").waitFor();
    await button("Search across projects").click();
    await header.getByText("Search across projects").waitFor();
    await page.locator("aside [aria-current]").first().waitFor();
    await page.waitForTimeout(330);
    await shot("desktop");
    await button("Build for macOS").click();
    await header.getByText("Build for macOS").waitFor();
    await button("Go back").click();
    await header.getByText("Search across projects").waitFor();
    await button("Go forward").click();
    await header.getByText("Build for macOS").waitFor();
    await page.keyboard.press("Alt+ArrowLeft");
    await header.getByText("Search across projects").waitFor();

    const filter = async (name: string, value: string | RegExp) => {
      await button("All projects, Chat filters").click();
      await page.getByLabel(name).click();
      await page.getByRole("option", { name: value }).click();
      await button("Close filters").click();
    };
    await filter("Filter by device", "laptop");
    expect(await button("Migrate to SQLite").count()).toBe(0);
    await button("Remove device filter for laptop").click();
    await filter("Filter by project", /· desk$/);
    expect(await button("Build for macOS").count()).toBe(0);
    await page.getByRole("button", { name: /^Remove project filter/ }).click();
    await button("All projects, Chat filters").click();
    await shot("filters");
    await button("Group by date").click();

    await button("Today").click();
    expect(await button("Migrate to SQLite").count()).toBe(0);
    await page.keyboard.press("ControlOrMeta+k");
    await search.fill("unlikely unmatched filter");
    await page
      .locator("aside")
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    expect(await search.inputValue()).toBe("");
    await search.fill("SQLite");
    await button("Migrate to SQLite").waitFor();
    await search.press("ArrowDown");
    expect(
      await button("Migrate to SQLite").evaluate(
        (el) => el === document.activeElement,
      ),
    ).toBe(true);
    await search.press("Escape");
    expect(await button("Migrate to SQLite").count()).toBe(0);
    await button("Today").click();
    await button("All projects, Chat filters").click();
    await button("Group by project").click();
    await button("Close filters").waitFor({ state: "detached" });
    await button("Migrate to SQLite").press("Shift+F10");
    const actions = page.getByRole("menu", {
      name: "Actions for Migrate to SQLite",
    });
    await actions.waitFor();
    expect(await actions.getAttribute("aria-description")).toContain("· desk");
    const items = ["New subchat", "Rename", "Pin", "Archive", "Delete…"];
    expect(await actions.getByRole("menuitem").allTextContents()).toEqual(
      items,
    );
    expect(await actions.innerText()).toBe(items.join("\n"));
    expect(await actions.getByRole("separator").count()).toBe(1);
    const color = (name: string) =>
      menu(name).evaluate((el) => getComputedStyle(el).color);
    expect(await color("Delete…")).toBe(await color("Archive"));
    await menu("Delete…").hover();
    expect(await color("Delete…")).not.toBe(await color("Archive"));
    await menu("Pin").click();
    await page.getByRole("heading", { name: "Pinned" }).waitFor();
    await button("Migrate to SQLite").click({ button: "right" });
    await menu("Archive").click();
    await button("Migrate to SQLite").waitFor({ state: "hidden" });
    const archive = button("Archive");
    const archivedChat = page
      .getByRole("region", { name: "Archived chats" })
      .getByRole("button", { name: "Migrate to SQLite", exact: true });
    await archive.click();
    expect(await archive.getAttribute("aria-expanded")).toBe("true");
    expect(
      await button("Search across projects").getAttribute("aria-current"),
    ).toBe("page");
    await archivedChat.click({ button: "right" });
    await menu("Restore").click();
    await archivedChat.waitFor({ state: "detached" });
    await archive.click();
    expect(await archive.getAttribute("aria-expanded")).toBe("false");
    await page.getByRole("heading", { name: "Pinned" }).waitFor();
    await button("Migrate to SQLite").click({ button: "right" });
    await menu("Rename").click();
    await page.getByLabel("Chat title").fill("Migration plan");
    await button("Save").click();
    await button("Migration plan").click({ button: "right" });
    await menu("Unpin").click();
    await page
      .getByRole("heading", { name: "Pinned" })
      .waitFor({ state: "hidden" });
    const confirmation = page.getByRole("switch", {
      name: "Ask before deleting a chat",
    });
    await button("Settings").click();
    await button("General").click();
    expect(await confirmation.isChecked()).toBe(true);
    await button("Close settings").click();
    await button("Migration plan").click({ button: "right" });
    await menu("Delete…").click();
    await page.getByRole("checkbox", { name: "Don't ask again" }).click();
    await button("Cancel").click();
    await button("Migration plan").click({ button: "right" });
    await menu("Delete…").click();
    const skip = page.getByRole("checkbox", { name: "Don't ask again" });
    expect(await skip.isChecked()).toBe(false);
    await skip.click();
    await button("Delete permanently").click();
    await button("Migration plan").waitFor({ state: "hidden" });
    await button("Keyboard shortcuts").click({ button: "right" });
    await menu("Delete permanently").waitFor();
    await page.keyboard.press("Escape");
    expect((await a.call("state.snapshot")).chats).toHaveLength(4);
    await page
      .locator('[role="dialog"], [role="menu"]')
      .first()
      .waitFor({ state: "detached" });
    await page.keyboard.press("ControlOrMeta+n");
    await header.getByText("New chat").waitFor();

    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("Created on send");
    expect((await a.call("state.snapshot")).chats).toHaveLength(4);
    await button("Search across projects").click();
    await header.getByText("Search across projects").waitFor();
    await button("Settings").click();
    await button("General").click();
    expect(await confirmation.isChecked()).toBe(false);
    await page.keyboard.press("ControlOrMeta+n");
    await header.getByText("New chat").waitFor();
    expect(await input.inputValue()).toBe("Created on send");
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await page.getByText("Echo: Created on send", { exact: true }).waitFor();
    expect((await a.call("state.snapshot")).chats).toHaveLength(5);
    const divider = page.getByRole("separator", { name: "Resize sidebar" });
    const initial = Number(await divider.getAttribute("aria-valuenow"));
    await divider.press("ArrowRight");
    expect(Number(await divider.getAttribute("aria-valuenow"))).toBe(
      initial + 12,
    );
    await page.reload();
    await divider.waitFor();
    await button("All projects, Chat filters").click();
    await button("Group by date").waitFor();
    await button("Close filters").click();
    expect(Number(await divider.getAttribute("aria-valuenow"))).toBe(
      initial + 12,
    );
    await divider.press("Enter");
    expect(Number(await divider.getAttribute("aria-valuenow"))).toBe(initial);
    await page.setViewportSize({ width: 390, height: 844 });
    await button("Chats").click();
    await button("Migrate to SQLite").waitFor({ state: "hidden" });
    await button("Mobile navigation").waitFor();
    await button("Mobile navigation").press("ContextMenu");
    await menu("Rename").waitFor();
    await page.keyboard.press("Escape");
    await menu("Rename").waitFor({ state: "hidden" });
    expect(await button("Mobile navigation").isVisible()).toBe(true);
    await shot("drawer");
    await button("Mobile navigation").click();
    await header.getByText("Mobile navigation").waitFor();
    await page.locator("aside").waitFor({ state: "hidden" });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth === innerWidth,
      ),
    ).toBe(true);
    await shot("phone");
    await button("Chats").click();
    await button("Build for macOS").waitFor();
    await b.stop();
    await page
      .locator("aside")
      .getByText("Offline", { exact: true })
      .waitFor({ timeout: 15000 });
    expect(await button("Build for macOS").isDisabled()).toBe(true);
    expect(errors).toEqual([]);
  } catch (reason) {
    await shot("failed");
    console.error(home, errors);
    throw reason;
  } finally {
    if (process.env.INF_UI_EVIDENCE) console.log("Sidebar screenshots", home);
    await browser.close();
    await b.stop();
    await a.stop();
    relay.kill();
    await relay.exited;
  }
}, 45000);

test("the first Personal chat stays local until a message is sent", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  try {
    await core.useEchoFixture();
    await connect(page, core.call);
    await page
      .getByRole("button", { name: "Open repository", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Add project" });
    await dialog.getByLabel("Project folder").fill("relative/path");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await dialog.getByRole("alert").filter({ hasText: "absolute" }).waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("Hello personal");
    const before = await core.call("state.snapshot");
    expect(before.chats).toHaveLength(0);
    expect(before.projects).toHaveLength(0);
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await page.getByText("Echo: Hello personal", { exact: true }).waitFor();
    const after = await core.call("state.snapshot");
    expect(after.projects.map((p: { name: string }) => p.name)).toEqual([
      "Personal",
    ]);
    expect(after.chats).toHaveLength(1);
    expect(after.turns).toHaveLength(1);
    expect(errors).toEqual([]);
  } catch (reason) {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({ path: join(home, "personal-failed.png") });
    console.error(home, errors);
    throw reason;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);

test("limits load independently for configured providers on the selected computer", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const codex = "inf.provider-codex";
  const agy = "inf.provider-antigravity";
  const calls: string[] = [];
  const delayed = Promise.withResolvers<void>();
  const identity = (host: string) => ({
    nodeId: host,
    deviceId: host,
    networkId: "sample",
  });
  let unavailable: string | null = codex;
  try {
    await connect(page, async (method, raw) => {
      let host = "desktop";
      if (method === "network.list")
        return {
          ...identity(host),
          configured: true,
          peers: ["laptop", "server"].map((deviceId) => ({
            deviceId,
            role: "node",
            online: true,
          })),
        };
      if (method === "network.call") {
        const remote = raw as { peer: string; method: string; params: object };
        host = remote.peer;
        method = remote.method;
        raw = remote.params;
      }
      if (method === "state.snapshot")
        return {
          identity: identity(host),
          projects: [],
          workspaces: [],
          chats: [],
          messages: [],
          turns: [],
          cursor: 1,
          plugins: [
            [codex, "Codex"],
            [agy, "Antigravity"],
          ].map(([id, name]) => ({
            id,
            provider: { id, name },
            enabled: id !== codex || host === "desktop",
            configured: host !== "server",
            version: "1",
            permissions: [],
          })),
        };
      const call = raw as { plugin: string; method: string };
      if (method !== "plugin.call" || call.method !== "limits") return [];
      calls.push(`${host}/${call.plugin}`);
      if (host === "desktop" && call.plugin === unavailable) {
        await delayed.promise;
        throw Error("Usage unavailable");
      }
      return {
        windows: [
          { name: host, usedPercent: call.plugin === agy ? 71 : 13 },
          ...(call.plugin === agy
            ? [{ name: "Other group · 7d", usedPercent: 99 }]
            : []),
        ],
      };
    });
    const popup = page.getByLabel("Provider limits", { exact: true });
    const choose = async (name: string) => {
      await popup.getByLabel("Server", { exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const refresh = popup.getByRole("button", { name: "Refresh limits" });
    const usage = (name: string) => popup.getByRole("progressbar", { name });
    await expect
      .poll(() => calls)
      .toEqual([`desktop/${codex}`, `desktop/${agy}`]);
    const quotas = page.getByRole("button", { name: "Limits", exact: true });
    await quotas
      .locator('[data-quota="inf.provider-antigravity"]')
      .getByText("29%")
      .waitFor();
    expect(await quotas.locator('[data-slot="provider-icon"]').count()).toBe(2);
    await quotas.click();
    await usage("desktop").waitFor();
    expect(await popup.getByText(/Other group/).count()).toBe(0);
    expect(await usage("desktop").getAttribute("aria-valuetext")).toBe(
      "71% used",
    );
    expect(await popup.locator('[data-slot="provider-icon"]').count()).toBe(2);
    await popup.getByText("Loading…", { exact: true }).waitFor();
    delayed.resolve();
    await popup.getByText(/Sign in to Codex/).waitFor();
    expect(await usage("desktop").count()).toBe(1);
    unavailable = agy;
    await refresh.click();
    await popup.getByText(/Couldn’t refresh Antigravity/).waitFor();
    expect(
      await usage("desktop").evaluateAll((bars) =>
        bars.map((bar) => bar.getAttribute("aria-valuetext")),
      ),
    ).toEqual(["13% used", "71% used"]);
    unavailable = null;
    await refresh.click();
    await popup
      .getByText(/Couldn’t refresh Antigravity/)
      .waitFor({ state: "hidden" });
    await expect.poll(() => refresh.isEnabled()).toBe(true);
    expect(
      await usage("desktop").evaluateAll((bars) =>
        bars.map((bar) => bar.getAttribute("aria-valuetext")),
      ),
    ).toEqual(["13% used", "71% used"]);
    expect(await quotas.textContent()).toBe("87%29%");
    await choose("laptop");
    await usage("laptop").waitFor();
    expect(await popup.getByText("Codex", { exact: true }).count()).toBe(0);
    expect(await popup.getByText("Antigravity", { exact: true }).count()).toBe(
      1,
    );
    await choose("server");
    await popup.getByText(/No configured providers/).waitFor();
    expect(await refresh.isDisabled()).toBe(true);
    expect(calls).toEqual([
      ...Array(3)
        .fill([`desktop/${codex}`, `desktop/${agy}`])
        .flat(),
      `laptop/${agy}`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    delayed.resolve();
    await browser.close();
  }
}, 30000);

test("chat sidebar mirrors provider marks, child branch controls and shares preloaded limits until refreshed", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const providerId = "inf.provider-codex";
  const chatId = "invites";
  const turnId = "turn";
  const user = "Write two invitations for $x + 1$ guests.";
  let limits = 0;
  const agent = (i: number) => ({
    id: String(i),
    name: ["Reviewer", i].join(" "),
    status: "completed",
    task: "Check invitations",
    result: "Checked the guest list.",
  });
  const identity = {
    nodeId: "studio",
    deviceId: "00000000-0000-4000-8000-000000000001",
    networkId: "sample",
  };
  const time = Date.now();
  try {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() =>
      localStorage.setItem("inf.codes.theme", "oled"),
    );
    await connect(page, async (method, raw) => {
      if (method === "network.list")
        return { ...identity, peers: [], configured: false };
      if (method === "state.snapshot")
        return {
          identity,
          projects: [{ id: "repo", name: "Atlas", path: "/Atlas" }],
          workspaces: [{ id: "ws", projectId: "repo", path: "/Atlas" }],
          chats: [
            {
              id: "agenda",
              title: "Agenda",
              workspaceId: "ws",
              revision: 1,
              updatedAt: time - 2000,
            },
            {
              id: chatId,
              title: "Invitations",
              workspaceId: "ws",
              revision: 1,
              updatedAt: time,
            },
          ],
          messages: [
            { id: "u", chatId, turnId, role: "user", text: user },
            {
              id: "a",
              chatId,
              turnId,
              role: "assistant",
              text: "Two draft invitations.",
            },
          ],
          turns: [
            {
              id: turnId,
              chatId,
              providerId,
              status: "completed",
              model: "Demo",
              subagents: [4, 0, 2, 1, 3].map(agent),
            },
          ],
          plugins: [
            {
              id: providerId,
              enabled: true,
              configured: true,
              version: "1",
              permissions: [],
              provider: { id: providerId, name: "Codex" },
            },
          ],
          cursor: 1,
        };
      if (method === "plugin.call") {
        const { method: name } = raw as { method: string };
        if (name === "getProvider") return { revision: 1, providerId };
        if (name === "limits") {
          limits++;
          return {
            windows: [
              { name: "5 hours", usedPercent: 14 },
              {
                name: "Weekly",
                usedPercent: 32,
                resetsAt: Math.round(time / 1000),
              },
            ],
          };
        }
      }
      return [];
    });
    const side = page.locator("aside");
    await page.locator('html[data-theme="oled"]').waitFor();
    const branch = side.getByRole("list", { name: "Subagents" });
    await branch.waitFor();
    expect(
      await side
        .locator('[data-chat-result] [data-slot="provider-icon"]')
        .count(),
    ).toBe(1);
    expect(await branch.locator('[data-slot="provider-icon"]').count()).toBe(5);
    expect(await branch.getByRole("button").count()).toBe(5);
    expect(await branch.getByRole("button").first().innerText()).toContain(
      "Reviewer 0",
    );
    expect(
      await page
        .locator("header [data-mascot]")
        .evaluate((el) => el.clientWidth),
    ).toBe(28);
    await side.getByRole("button", { name: /^Collapse subagents/ }).click();
    await branch.waitFor({ state: "hidden" });
    await side.getByRole("button", { name: /^Show subagents/ }).click();
    await branch.waitFor();
    await expect.poll(() => limits).toBe(1);
    const status = page.getByRole("contentinfo", { name: "Status bar" });
    const quota = status.getByRole("button", { name: "Limits", exact: true });
    await quota.getByText("86%", { exact: true }).waitFor();
    expect(await quota.textContent()).toBe("86%");
    expect(await quota.locator('[data-slot="provider-icon"]').count()).toBe(1);
    await page.keyboard.press("Control+b");
    await side
      .getByRole("button", { name: "Agenda" })
      .waitFor({ state: "hidden" });
    await quota.click();
    const progress = page.getByRole("progressbar", { name: "Weekly" });
    await progress.waitFor();
    const popup = page.locator(
      '[data-slot="popover-content"][aria-label="Provider limits"]',
    );
    await popup.getByText("This computer", { exact: true }).waitFor();
    const styles = await popup.evaluate((el) => {
      const header = el.querySelector(".border-b");
      if (!header) throw Error("Missing limits header");
      const lists = Array.from(el.querySelectorAll("ul"), (list) => {
        const style = getComputedStyle(list);
        return [style.margin, style.paddingInlineStart, style.paddingInlineEnd];
      });
      return {
        divider: getComputedStyle(header).borderBottom,
        lists,
        markers: Array.from(
          el.querySelectorAll("li"),
          (item) => getComputedStyle(item).listStyleType,
        ),
      };
    });
    expect(styles).toEqual({
      divider: "1px solid rgb(26, 26, 26)",
      lists: [
        ["0px", "16px", "16px"],
        ["0px", "0px", "0px"],
      ],
      markers: ["none", "none", "none"],
    });
    expect(await progress.getAttribute("aria-valuetext")).toBe("32% used");
    await page.keyboard.press("Escape");
    await progress.waitFor({ state: "hidden" });
    await status.getByRole("button", { name: "Limits", exact: true }).click();
    await progress.waitFor();
    expect(limits).toBe(1);
    await page.getByRole("button", { name: "Refresh limits" }).click();
    await expect.poll(() => limits).toBe(2);
    await page.keyboard.press("Escape");
    await progress.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+b");
    await branch.waitFor();
    const event = page.evaluate(
      () =>
        new Promise((resolve) =>
          window.addEventListener(
            "inf:subagent",
            (e) => resolve((e as CustomEvent).detail),
            { once: true },
          ),
        ),
    );
    await branch.getByRole("button").first().click();
    expect(await event).toEqual({ chatId, turnId, subagentId: "0" });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
