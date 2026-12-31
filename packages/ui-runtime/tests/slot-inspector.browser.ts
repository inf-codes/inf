import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { LocalViews, Slot } from "../src";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

function fixture(mobile: boolean) {
  const identity = { deviceId: "desktop", nodeId: "node", networkId: "mesh" };
  const provider = { id: "studio.provider", name: "Studio" };
  let revision = 1;
  let enabled = true;
  const call = async (method: string, args: object): Promise<unknown> => {
    const request = args as { method: string; params: object; after: number };
    if (method === "network.list")
      return mobile
        ? {
            mobile,
            deviceId: "phone",
            configured: true,
            peers: [{ deviceId: "desktop", role: "node", online: true }],
          }
        : { ...identity, configured: false, peers: [] };
    if (method === "network.call") return call(request.method, request.params);
    if (method === "updates.info") return null;
    if (method === "plugin.call" && request.method === "getProvider")
      return { providerId: provider.id, revision: 1 };
    if (method === "events.list")
      return request.after < revision ? [{ seq: revision }] : [];
    if (method === "state.snapshot")
      return {
        identity,
        cursor: revision,
        viewsRevision: revision,
        projects: [],
        workspaces: [],
        chats: [],
        messages: [],
        turns: [],
        plugins: [
          {
            id: provider.id,
            version: "1.0.0",
            provider,
            permissions: [],
            configured: true,
            enabled: true,
          },
        ],
      };
    if (method === "views.list")
      return {
        revision,
        views: [
          { id: "inf.slot-overlay", bundled: true, required: false, enabled },
        ],
      };
    return [];
  };
  return {
    call,
    disable() {
      enabled = false;
      revision++;
    },
  };
}

// Use the production view API, including React from the loaded host bundle.
// The fixture contributes a nested slot alongside an unowned insertion point
// and a hidden mount. No inspector attributes are injected by this test.
async function addView(page: Page) {
  await page.evaluate(() => {
    const { register, modules } = (
      window as unknown as {
        __INF_UI__: {
          register: LocalViews["register"];
          modules: {
            react: typeof import("react");
            "@inf.codes/ui-runtime": { Slot: typeof Slot };
          };
        };
      }
    ).__INF_UI__;
    const { createElement: h } = modules.react;
    const slot = (name: string) =>
      h(modules["@inf.codes/ui-runtime"].Slot, { name, context: {} });
    register(
      {
        id: "studio.notes",
        version: "1.0.0",
        permissions: [],
        requires: {
          uiApi: "^1.0.0",
          slots: ["workbench.bottom/v1", "notes.field/v1"],
        },
      },
      (ui) => {
        ui.slots.add("workbench.bottom/v1", () =>
          h(
            "aside",
            {
              style: {
                position: "fixed",
                right: 20,
                top: "24%",
                zIndex: 25,
                padding: 8,
                border: "1px solid currentColor",
                borderRadius: 8,
              },
            },
            slot("notes.field/v1"),
            slot("notes.empty/v1"),
            h("div", { hidden: true }, slot("notes.hidden/v1")),
          ),
        );
        ui.slots.add("notes.field/v1", () =>
          h("input", { "aria-label": "Studio note" }),
        );
      },
    );
  });
}

async function inspect(
  page: Page,
  home: string,
  mobile: boolean,
  disable: () => void,
) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const press = (target: Locator) => (mobile ? target.tap() : target.click());
  const shot = async (name: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, `inspector-${name}.png`),
        animations: "disabled",
      });
  };
  if (process.env.INF_UI_EVIDENCE)
    console.log("Slot inspector evidence", mobile ? "mobile" : "desktop", home);
  await button("Settings").waitFor();
  await addView(page);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Keep the draft");
  const draft = await composer.elementHandle();
  const note = page.getByRole("textbox", { name: "Studio note" });
  await note.fill("Unsaved work");
  const original = await note.elementHandle();
  const preserved = async () => {
    expect(await draft.evaluate((node) => node.isConnected)).toBe(true);
    expect(await composer.inputValue()).toBe("Keep the draft");
    expect(await original.evaluate((node) => node.isConnected)).toBe(true);
    expect(await note.inputValue()).toBe("Unsaved work");
  };
  const markers = page.locator(
    "template[data-inf-slot-start],template[data-inf-slot-end]",
  );
  const labels = page.locator("[data-slot-highlight]");
  const catalog = button("Slot catalog");
  const search = page.getByRole("searchbox", {
    name: "Search by slot or owner",
  });
  const empty = page.locator(
    '[data-slot-highlight="notes.empty/v1"][data-empty="true"]',
  );
  const field = page.locator(
    '[data-slot-highlight="notes.field/v1"][data-empty="false"]',
  );
  expect(await markers.count()).toBe(0);
  await page.keyboard.press(mobile ? "Control+Shift+L" : "Meta+Shift+L");
  await empty.waitFor();
  await field.waitFor();
  expect(
    await page.locator('[data-slot-highlight="notes.hidden/v1"]').count(),
  ).toBe(0);
  await preserved();
  await press(note);
  expect(await note.evaluate((el) => document.activeElement === el)).toBe(true);
  await shot("highlights");
  await press(catalog);
  await search.fill("notes.");
  const rows = page
    .getByRole("list", { name: "Slot catalog" })
    .getByRole("listitem");
  await press(button("Mounted"));
  await expect.poll(() => rows.count()).toBe(3);
  expect(
    await rows.filter({ hasText: "notes.hidden/v1" }).innerText(),
  ).toContain("1 mounted · 0 visible");
  await press(button("Visible"));
  await expect.poll(() => rows.count()).toBe(2);
  await press(button("Empty"));
  await expect.poll(() => rows.count()).toBe(1);
  expect(await rows.innerText()).toContain("1 mounted · 1 visible · 1 empty");
  expect(await rows.innerText()).toContain("No owners");
  await shot("empty");
  await press(button("Mounted"));
  await search.fill("studio.notes");
  await button("Copy slot name notes.field/v1").waitFor();
  await press(button("Highlight only notes.field/v1"));
  await field.waitFor();
  expect(await labels.count()).toBe(1);
  await press(button("Move inspector to bottom"));
  const bar = page.locator('.slot-inspector-bar[data-edge="bottom"]');
  await bar.waitFor();
  expect(
    await bar.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return (
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight &&
        box.top > innerHeight / 2
      );
    }),
  ).toBe(true);
  await press(button("Show all"));
  await empty.waitFor();
  await press(button("Turn off slot highlights"));
  await markers.first().waitFor({ state: "detached" });
  await preserved();

  await press(button("Settings"));
  if (mobile) {
    await press(
      page
        .getByLabel("Settings section", { exact: true })
        .filter({ visible: true })
        .last(),
    );
    await press(
      page.getByRole("option", { name: "Slot Inspector", exact: true }),
    );
  } else await press(button("Slot Inspector"));
  await search.fill("notes.");
  await press(button("Unowned"));
  await expect.poll(() => rows.count()).toBe(2);
  expect(await rows.allTextContents()).toEqual([
    expect.stringContaining("notes.empty/v1"),
    expect.stringContaining("notes.hidden/v1"),
  ]);
  const toggle = page.getByRole("switch", { name: "Highlight slots" });
  expect(await toggle.isChecked()).toBe(false);
  await shot("settings");
  await press(toggle);
  await catalog.waitFor();
  await page.locator('[data-slot-highlight="app.root/v1"]').waitFor();
  expect(await field.count()).toBe(0);
  await press(button("Close settings"));
  await empty.waitFor();
  await preserved();
  disable();
  await catalog.waitFor({ state: "detached" });
  await markers.first().waitFor({ state: "detached" });
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyL",
          shiftKey: true,
          ctrlKey: true,
          cancelable: true,
        }),
      ),
    ),
  ).toBe(true);
  await preserved();
}

test("desktop slot inspector preserves mounted views and stops when disabled", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  try {
    const page = browser.pages()[0];
    const core = fixture(false);
    await connect(page, core.call);
    await inspect(page, home, false, core.disable);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 45000);

test("phone slot inspector handles touch, hidden mounts and empty insertion points", async () => {
  const { home, browser, connect, page, errors } = await mobileHarness();
  try {
    const core = fixture(true);
    await page.setViewportSize({ width: 320, height: 680 });
    await connect(core.call);
    await inspect(page, home, true, core.disable);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 45000);
