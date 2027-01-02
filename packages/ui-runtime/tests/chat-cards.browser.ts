import { expect, test } from "bun:test";
import { join } from "node:path";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("phone chat rows keep their project, status and long-press actions across layouts", async () => {
  const { browser, page, errors, connect } = await mobileHarness();
  const now = Date.now();
  const providerId = "inf.provider-codex";
  const title = "Review the checkout on a very narrow phone";
  const state = {
    identity: { deviceId: "mac", nodeId: "mac", networkId: "n" },
    projects: [{ id: "p", name: "Orbit", path: "/Orbit" }],
    workspaces: [{ id: "w", projectId: "p", path: "/Orbit" }],
    chats: [
      {
        id: "pin",
        workspaceId: "w",
        title: "Plan",
        pinned: true,
        revision: 1,
        updatedAt: now - 25 * 60000,
      },
      {
        id: "other",
        workspaceId: "w",
        title: "Checkout notes",
        revision: 1,
        updatedAt: now - 60_000,
      },
      { id: "c", workspaceId: "w", title, revision: 1, updatedAt: now },
    ],
    messages: [],
    turns: [
      {
        id: "t",
        chatId: "c",
        providerId,
        status: "running",
        subagents: [{ id: "a", name: "Payment", status: "waiting_for_input" }],
      },
    ],
    plugins: [
      { id: "inf.files", enabled: true, version: "1", permissions: [] },
    ],
    cursor: 1,
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const chat = button(title);
  const children = page.getByRole("list", { name: "Subagents" });
  const project = "[data-chat-project]";
  try {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "language", { value: "en-US" }),
    );
    await page.clock.setFixedTime(now);
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "mac", role: "node", online: true }],
        };
      const call = params as { method: string; params: { method: string } };
      if (call.method === "state.snapshot") return state;
      if (call.method === "views.list") return { views: [] };
      if (call.method === "plugin.call" && call.params.method === "branch")
        return { branch: "feature/checkout" };
      return [];
    });
    await button("Chats").tap();
    await chat.getByText("feature/checkout").waitFor();
    expect(await chat.getAttribute("aria-current")).toBe("page");
    const selection = chat.locator(":scope > span > .chat-highlight");
    expect(await selection.boundingBox()).toEqual(await chat.boundingBox());
    expect(
      await selection.evaluate((el) => getComputedStyle(el).backgroundColor),
    ).not.toBe("rgba(0, 0, 0, 0)");
    expect(await chat.locator(project).innerText()).toBe("Orbit");
    await button("Active").waitFor();
    expect(await chat.locator("[data-chat-status]").innerText()).toBe(
      "Working",
    );
    expect(await button("Plan").locator("time").innerText()).toBe("25m");
    await page.clock.setFixedTime(now + 3600000);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await button("Plan").getByText("1h", { exact: true }).waitFor();
    await button("All projects, Chat filters").tap();
    await button("Group by project").tap();
    expect(await chat.locator(project).count()).toBe(0);
    const color = await button("Orbit")
      .locator(project)
      .evaluate((el) => getComputedStyle(el).color);
    expect(
      await button("Plan")
        .locator(project)
        .evaluate((el) => getComputedStyle(el).color),
    ).toBe(color);
    expect(await children.locator("[data-chat-status]").innerText()).toBe(
      "Needs you",
    );
    await page.locator('[data-chat-children="waiting"]').tap();
    await children.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /^Show subagents/ }).tap();
    await children.waitFor();

    // On a folded phone the right edge belongs to the system bar. Long
    // pressing a project row there should leave the menu over the drawer.
    await page.setViewportSize({ width: 466, height: 678 });
    await page.evaluate(() =>
      window.__infLayout?.({
        edge: "right",
        inset: 84,
        top: 120,
        bottom: 20,
        width: 48,
        offset: 12,
      }),
    );
    const notes = button("Checkout notes");
    const rect = await notes.boundingBox();
    if (!rect) throw Error("Grouped chat missing");
    const point = { x: rect.x + rect.width - 24, y: rect.y + rect.height / 2 };
    const touch = await page.context().newCDPSession(page);
    const start = (at = point) =>
      touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [at],
      });
    const release = () =>
      touch.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    await start();
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: point.x, y: point.y - 36 }],
    });
    // Hold past the long-press threshold after moving to scroll.
    await page.waitForTimeout(600);
    await release();
    expect(await page.getByRole("menu").count()).toBe(0);
    await start();
    const menu = page.getByRole("menu", { name: "Actions for Checkout notes" });
    await menu.waitFor();
    await release();
    expect(
      await menu.evaluate((el) => el.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(466 - 84);
    // A signed chat-list update can run inside an older embedded host
    // whose positioner lacks the slot used to scope shared utilities.
    await menu.evaluate((el) => el.parentElement?.removeAttribute("data-slot"));
    await page.getByRole("menuitem", { name: "Rename" }).tap();
    expect(await page.getByLabel("Chat title").inputValue()).toBe(
      "Checkout notes",
    );
    await button("Cancel").tap();
    expect(await chat.getAttribute("aria-current")).toBe("page");
    await page.evaluate(() => window.__infLayout?.({ edge: "none" }));
    await page.setViewportSize({ width: 360, height: 740 });

    // The filter popover, its select and row menus all portal above the drawer.
    await button("All projects, Chat filters").tap();
    await page.getByLabel("Filter by project", { exact: true }).tap();
    await page.getByRole("option", { name: "Orbit" }).tap();
    await button("Group by date").tap();
    await button("Remove project filter for Orbit").waitFor();
    expect(await chat.locator(project).innerText()).toBe("Orbit");
    expect(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    const plan = button("Plan");
    expect(
      await plan
        .locator("time")
        .evaluate(
          (el) =>
            getComputedStyle(el.parentElement as HTMLElement).paddingInlineEnd,
        ),
    ).toBe("0px");
    const box = await plan.boundingBox();
    if (!box) throw Error("Pinned chat missing");
    await start({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await page.getByRole("menu", { name: "Actions for Plan" }).waitFor();
    await release();
    await touch.detach();
    await page.getByRole("menuitem", { name: "Rename" }).tap();
    expect(await page.getByLabel("Chat title").inputValue()).toBe("Plan");
    await button("Cancel").tap();
    expect(await chat.getAttribute("aria-current")).toBe("page");
    await plan.tap();
    await chat.waitFor({ state: "hidden" });
    await button("Chats").tap();
    expect(await button("Plan").getAttribute("aria-current")).toBe("page");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("Active shows a checkout and its child requests together, and can sort waiting threads first", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const now = Date.now();
  const identity = { deviceId: "studio", nodeId: "studio", networkId: "local" };
  const chats = [
    {
      id: "plan",
      title: "Plan the spring release",
      workspaceId: "main",
      pinned: true,
      minutes: 25,
    },
    {
      id: "checkout",
      title: "Build one-page checkout",
      workspaceId: "checkout",
      minutes: 3,
    },
    {
      id: "pay",
      parentChatId: "checkout",
      title: "Express pay buttons",
      workspaceId: "checkout",
      minutes: 3,
    },
    {
      id: "address",
      parentChatId: "checkout",
      title: "Address autocomplete",
      workspaceId: "checkout",
      minutes: 4,
    },
    {
      id: "tests",
      parentChatId: "checkout",
      title: "Checkout tests",
      workspaceId: "checkout",
      minutes: 5,
    },
    {
      id: "refunds",
      title: "Stop duplicate refunds",
      workspaceId: "payments",
      minutes: 12,
    },
    {
      id: "events",
      title: "Retry failed webhooks",
      workspaceId: "payments",
      minutes: 8,
    },
    {
      id: "docs",
      title: "Improve docs search",
      workspaceId: "docs",
      minutes: 51,
    },
  ];
  const providerId = "inf.provider-codex";
  const state = {
    identity,
    projects: [
      { id: "store", name: "storefront", path: "/storefront" },
      { id: "pay", name: "payments-api", path: "/payments-api" },
      { id: "docs", name: "docs-site", path: "/docs-site" },
    ],
    workspaces: [
      { id: "main", projectId: "store", path: "/storefront" },
      {
        id: "checkout",
        projectId: "store",
        path: "/trees/checkout",
        isWorktree: true,
      },
      { id: "payments", projectId: "pay", path: "/payments-api" },
      { id: "docs", projectId: "docs", path: "/docs-site" },
    ],
    chats: chats.map(({ minutes, ...chat }) => ({
      ...chat,
      revision: 1,
      updatedAt: now - minutes * 60000,
    })),
    messages: [],
    turns: chats.map(({ id }) => ({
      id: `t-${id}`,
      chatId: id,
      providerId,
      status: ["pay", "refunds"].includes(id)
        ? "waiting_for_input"
        : ["address", "events"].includes(id)
          ? "running"
          : "completed",
    })),
    plugins: [
      { id: "inf.files", version: "1", permissions: [], enabled: true },
    ],
    cursor: 1,
  };
  try {
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "language", { value: "en-US" });
      localStorage.setItem("inf.workbench.sidebar-width", "340");
      localStorage.setItem("inf.chat-list.grouping", "active");
    });
    await connect(page, async (method, raw) => {
      if (method === "network.list")
        return { ...identity, peers: [], configured: false };
      if (method === "state.snapshot") return state;
      const call = raw as { method: string; params: { workspaceId: string } };
      if (method === "plugin.call" && call.method === "branch") {
        const name = call.params.workspaceId;
        return {
          branch:
            name === "checkout"
              ? "feat/one-page-checkout"
              : name === "payments"
                ? "fix/duplicate-refunds"
                : "main",
        };
      }
      return [];
    });
    const side = page.getByRole("navigation", { name: "Projects and chats" });
    const checkout = button("Build one-page checkout");
    await checkout.click();
    await checkout.getByText("feat/one-page-checkout").waitFor();
    expect(await checkout.locator("[data-chat-worktree]").innerText()).toBe(
      "checkout",
    );
    expect(
      await button("Address autocomplete")
        .locator("[data-chat-status]")
        .innerText(),
    ).toBe("Working");
    expect(
      await button("Express pay buttons")
        .locator("[data-chat-status]")
        .innerText(),
    ).toBe("Needs you");
    const order = () =>
      side
        .locator('[data-chat-depth="0"] [data-chat-result]')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute("aria-label")));
    const recent = [
      "Plan the spring release",
      "Build one-page checkout",
      "Retry failed webhooks",
      "Stop duplicate refunds",
      "Improve docs search",
    ];
    expect(await order()).toEqual(recent);
    await button("Sort chats").click();
    await button("Needs you first").click();
    const prioritized = [recent[0], recent[1], recent[3], recent[2], recent[4]];
    expect(await order()).toEqual(prioritized);
    await page.mouse.move(890, 500);
    if (process.env.INF_UI_EVIDENCE) {
      console.info("Cards preview", home);
      for (const colorScheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.evaluate(() => document.fonts.ready);
        await side.screenshot({
          path: join(home, `cards-${colorScheme}.png`),
          animations: "disabled",
        });
      }
    }
    await page.reload();
    await button("Active").waitFor();
    expect(await order()).toEqual(prioritized);
    await button("Active").click();
    await button("Active").locator('[data-chat-status="waiting"]').waitFor();
    await button("Active").click();
    await button("Sort chats").click();
    await button("Recent activity").click();
    expect(await order()).toEqual(recent);
    // Both the selected and previously selected rows must keep their right edge.
    const docs = button("Improve docs search");
    for (const chat of [docs, checkout, docs]) {
      await chat.click();
      expect(await chat.getAttribute("aria-current")).toBe("page");
      for (const row of [docs, checkout]) {
        const right = await row.evaluate((el) => {
          const edge = el.getBoundingClientRect().right;
          const padding = Number.parseFloat(getComputedStyle(el).paddingRight);
          return Array.from(
            el.querySelectorAll('time, [data-slot="provider-icon"]'),
            (item) =>
              Math.round(edge - padding - item.getBoundingClientRect().right),
          );
        });
        expect(right).toEqual([0, 0]);
      }
    }
    await page.getByRole("separator", { name: "Resize sidebar" }).press("Home");
    if (process.env.INF_UI_EVIDENCE) {
      await side.screenshot({
        path: join(home, "cards-narrow.png"),
        animations: "disabled",
      });
    }
    expect(await side.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
