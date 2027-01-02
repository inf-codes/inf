import { expect, test } from "bun:test";
import { mobileHarness } from "./mobile-harness";

test("Duo keeps the model picker in the chat pane across folds, keyboard and rotation", async () => {
  const { browser, page, errors, connect } = await mobileHarness();
  const provider = "inf.provider-codex";
  const longName = "Long model label ".repeat(6).trim();
  const state = {
    identity: { deviceId: "mac", nodeId: "mac", networkId: "n" },
    projects: [{ id: "p", name: "Atlas", path: "/Atlas" }],
    workspaces: [{ id: "w", projectId: "p", path: "/Atlas" }],
    chats: [{ id: "c", workspaceId: "w", title: "Demo", revision: 1 }],
    messages: [],
    turns: [],
    plugins: [
      {
        id: provider,
        provider: { id: provider, name: "Codex" },
        permissions: [],
        version: "1.0.0",
        enabled: true,
        configured: true,
      },
    ],
    cursor: 1,
  };
  const button = page.getByRole("button", { name: "Model and reasoning" });
  // The titlebar keeps its overflow menu mounted for plugin shortcuts.
  const popup = page.locator('[data-slot="popover-content"][data-open]');
  const sheet = page.locator('[data-slot="sheet-content"]');
  async function bar(edge: "left" | "right" | "none", inset = 84) {
    await page.evaluate(
      ({ edge, inset }) => {
        if (edge === "none") return window.__infLayout?.({ edge });
        window.__infLayout?.({
          edge,
          inset,
          top: 120,
          bottom: 20,
          width: 48,
          offset: 12,
          division: 480,
          gap: 12,
        });
      },
      { edge, inset },
    );
  }
  // The trigger can remain stationary while the usable pane changes width.
  // Wait for Base UI to recompute the position and check actual tap targets.
  async function checkBounds() {
    await page.waitForFunction(() => {
      const box = document
        .querySelector("[data-chat-pane]")
        ?.getBoundingClientRect();
      const picker = document.querySelector(
        '[data-slot="popover-content"][data-open]',
      );
      const menu = picker?.getBoundingClientRect();
      const { dataset, style } = document.documentElement;
      const inset = Number.parseFloat(style.getPropertyValue("--bar-inset"));
      if (
        !box ||
        !menu ||
        !inset ||
        (dataset.verticalBar === "right" && menu.right > innerWidth - inset) ||
        (dataset.verticalBar === "left" && menu.left < inset) ||
        menu.width < 300 ||
        menu.left < box.left ||
        menu.right > box.right ||
        menu.top < box.top ||
        menu.bottom > box.bottom
      )
        return false;
      return [
        'input[type="search"]',
        '[data-model-position="0"]',
        '[role="combobox"]',
      ].every((selector) => {
        const item = picker?.querySelector(selector);
        if (!item) return false;
        const { top, bottom, height, x, width } = item.getBoundingClientRect();
        return (
          height >= 40 &&
          top >= menu.top &&
          bottom <= menu.bottom &&
          item.contains(
            document.elementFromPoint(x + width / 2, top + height / 2),
          )
        );
      });
    });
  }
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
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
      if (call.method !== "plugin.call") return [];
      switch (call.params.method) {
        case "getProvider":
          return { providerId: provider, revision: 0 };
        case "preferences":
          return { model: "demo", revision: 0 };
        case "check":
          return {
            models: [
              {
                id: "demo",
                name: "Demo",
                default: true,
                supportedEfforts: ["low", "high"],
                serviceTiers: ["default", "fast"],
              },
              { id: "long", name: longName, default: false },
            ],
          };
        default:
          return [];
      }
    });
    await button.waitFor();
    await bar("right");
    await button.tap();
    await checkBounds();
    const search = popup.getByRole("searchbox");
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(
      false,
    );
    await bar("right", 110);
    await checkBounds();
    await bar("left");
    await checkBounds();
    await search.tap();
    await page.setViewportSize({ width: 951, height: 300 });
    await checkBounds();
    await page.setViewportSize({ width: 669, height: 860 });
    await sheet.waitFor();
    for (const edge of ["left", "right", "none"] as const) {
      await bar(edge);
      await page.waitForFunction((edge) => {
        const bounds = document
          .querySelector('[data-slot="sheet-content"]')
          ?.getBoundingClientRect();
        return (
          bounds?.left === (edge === "left" ? 84 : 0) &&
          bounds.right === innerWidth - (edge === "right" ? 84 : 0) &&
          bounds.bottom <= innerHeight &&
          bounds.top >= 0
        );
      }, edge);
    }
    await sheet.getByRole("button", { name: longName }).tap();
    await sheet.waitFor({ state: "hidden" });
    expect(await button.innerText()).toContain(longName);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
