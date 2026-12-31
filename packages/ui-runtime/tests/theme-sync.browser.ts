import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import { setupThemes, themes } from "../../../apps/core/tests/theme-fixture";
import { presets } from "../../../plugins/theme-assist/palette";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function selected(page: Page, name: string) {
  await button(page, name).and(page.locator('[aria-pressed="true"]')).waitFor();
}

async function primary(page: Page, color: string) {
  await page.waitForFunction(
    (expected) =>
      document.documentElement.style.getPropertyValue("--primary") === expected,
    color,
  );
}

test("the desktop and Expo WebView share saved palettes but choose themes independently", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const page = desktop.browser.pages()[0];
  const phone = mobile.page;
  const core = start();
  const manage = async (name: string, action: string) => {
    await button(phone, `Manage ${name}`).tap();
    await phone.getByRole("menuitem", { name: action, exact: true }).tap();
  };
  try {
    await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "Themes",
    });
    // Only the desktop had a library before the first connection. The phone
    // starts in another browser with its own origin and no access to this data.
    await page.addInitScript((colors) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem(
        "inf.codes.customThemes",
        JSON.stringify([
          {
            id: "custom-00112233445566778899aabbccddeeff",
            name: "Dusk",
            colors,
          },
        ]),
      );
    }, presets.dark);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await desktop.connect(page, core.call);
    page.setDefaultTimeout(15_000);
    await button(page, "Settings").click();
    await button(page, "Appearance").click();
    await selected(page, "Follow system");
    await page.locator("html:not(.dark,[data-theme])").waitFor();
    await button(page, "Dusk").waitFor();

    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    phone.setDefaultTimeout(15_000);
    await mobile.connect(async (method, params) => {
      if (method === "updates.info") return null;
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const rpc = params as { peer: string; method: string; params: object };
      if (rpc.peer !== "desktop") throw Error("Unexpected theme host");
      return core.call(rpc.method, rpc.params);
    });
    await button(phone, "Settings").tap();
    await phone
      .getByLabel("Settings section", { exact: true })
      .filter({ visible: true })
      .last()
      .tap();
    await phone.getByRole("option", { name: "Appearance" }).tap();
    await button(phone, "Dusk").waitFor();
    await selected(phone, "Follow system");
    await phone.locator("html.dark:not([data-theme])").waitFor();

    await button(page, "New theme").click();
    const create = page.getByRole("dialog", { name: "New theme" });
    await create.getByRole("button", { name: "Light", exact: true }).click();
    await create.getByLabel("Theme name", { exact: true }).fill("Harbor");
    await create.getByLabel("Primary hex", { exact: true }).fill("#1e3668");
    await button(page, "Save theme").click();
    await selected(page, "Harbor");
    await primary(page, "#1e3668");
    await button(phone, "Harbor").waitFor();
    await selected(phone, "Follow system");
    expect(await phone.locator("html[data-custom-frame]").count()).toBe(0);
    await button(phone, "Harbor").tap();
    await selected(phone, "Harbor");
    await primary(phone, "#1e3668");

    await manage("Harbor", "Edit");
    const edit = phone.getByRole("dialog", { name: "Edit theme" });
    await edit.getByLabel("Theme name", { exact: true }).fill("Marina");
    await edit.getByLabel("Primary hex", { exact: true }).fill("#521782");
    await button(phone, "Save theme").tap();
    for (const client of [phone, page]) {
      await selected(client, "Marina");
      await primary(client, "#521782");
      expect(await button(client, "Harbor").count()).toBe(0);
    }

    await button(phone, "OLED").tap();
    await selected(phone, "OLED");
    await manage("Marina", "Remove");
    const remove = phone.getByRole("dialog", { name: "Remove theme?" });
    expect(await remove.innerText()).toContain("shared library on all devices");
    await selected(page, "Marina");
    if (process.env.INF_UI_EVIDENCE) {
      for (const [client, name] of [
        [page, "desktop"],
        [phone, "phone"],
      ] as const) {
        const path = join(desktop.home, `theme-sync-${name}.png`);
        await client.screenshot({ path, animations: "disabled" });
        console.log("Shared themes", path);
      }
    }
    await button(phone, "Remove theme").tap();
    await remove.waitFor({ state: "hidden" });
    for (const client of [phone, page]) {
      await button(client, "Marina").waitFor({ state: "detached" });
      expect(await button(client, "Dusk").count()).toBe(1);
    }
    await selected(phone, "OLED");
    await phone.locator('html.dark[data-theme="oled"]').waitFor();
    await selected(page, "Follow system");
    await page
      .locator("html:not(.dark,[data-custom-frame],[data-theme])")
      .waitFor();
    await primary(page, "");
    expect(desktop.errors).toEqual([]);
    expect(mobile.errors).toEqual([]);
  } finally {
    await desktop.browser.close();
    await mobile.browser.close();
    await core.stop();
  }
}, 75_000);

test("offline installs merge with another client and survive a lost write receipt", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const { core, send } = await setupThemes();
  const key = "inf.codes.customThemes";
  let offline = true;
  let writes = 0;
  try {
    await send("themes");
    await connect(page, async (method, params) => {
      const request = params as { plugin?: string; method?: string };
      if (method === "plugin.call" && request.plugin === "inf.themes") {
        if (offline) throw Error("offline");
        if (request.method === "replace") {
          writes++;
          await core.call(method, params);
          throw Error("receipt lost");
        }
      }
      return core.call(method, params);
    });
    await button(page, "Install theme").click();
    await button(page, "Apply theme").waitFor();
    const other = {
      ...themes[1],
      id: "custom-00112233445566778899aabbccddeeff",
    };
    await core.plugin("inf.themes", "replace", {
      expectedRevision: 0,
      themes: [other],
    });
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const waitForSync = (revision: number) =>
      page.waitForFunction(
        ({ key, revision }) =>
          JSON.parse(localStorage.getItem(`${key}.synced`) ?? "null")
            ?.revision === revision,
        { key, revision },
      );
    await waitForSync(2);
    const shared = await core.plugin("inf.themes", "list");
    expect(shared.themes).toEqual([
      other,
      { ...themes[0], id: expect.any(String) },
    ]);
    expect(writes).toBe(1);
    // Missing storage is not a request to delete every theme on the computer.
    await page.evaluate((key) => {
      localStorage.removeItem(key);
      window.dispatchEvent(new Event("focus"));
    }, key);
    await page.waitForFunction((key) => !!localStorage.getItem(key), key);
    expect(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "[]"),
        key,
      ),
    ).toEqual(shared.themes);
    await core.plugin("inf.themes", "replace", {
      expectedRevision: 2,
      themes: [other],
    });
    await waitForSync(3);
    await button(page, "Install theme").waitFor();
    expect(writes).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 35_000);
