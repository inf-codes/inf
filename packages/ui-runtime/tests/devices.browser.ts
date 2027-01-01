import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness, startRelay } from "./browser";

test("pair two independent nodes, switch without losing drafts and recover when a peer disconnects", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const relay = startRelay();
  const owner = start();
  const laptop = start();
  try {
    const url = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    await owner.open("This computer chat");
    const a = browser.pages()[0];
    const b = await browser.newPage();
    const launched: unknown[] = [];
    await connect(a, async (method, params) => {
      if (method === "network.profiles")
        return { current: null, profiles: ["travel"] };
      if (method === "network.openProfile") {
        launched.push(params);
        return { opened: true };
      }
      return owner.call(method, params);
    });
    await connect(b, laptop.call);
    const button = (tab: Page, name: string) =>
      tab.getByRole("button", { name, exact: true });
    const message = a.getByRole("textbox", { name: "Message", exact: true });
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      a.screenshot({ path: join(home, `${name}.png`), animations: "disabled" });
    await a.bringToFront();
    await message.fill("Local draft");
    await button(a, "Devices").click();
    const settings = (page: Page) =>
      page.getByRole("main", { name: "Settings" });
    await settings(a).getByRole("heading", { name: "Inf Devices" }).waitFor();
    expect(await button(a, "Settings").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(await button(a, "Devices").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(await a.getByRole("dialog").count()).toBe(0);
    const manage = async (label: string, action: string) => {
      await button(a, `Manage ${label}`).click();
      await a.getByRole("menuitem", { name: action, exact: true }).click();
    };
    await manage("This computer", "Check connection");
    await settings(a)
      .getByText(/^\d+ ms$/)
      .waitFor();
    await button(a, "Connect phone").waitFor();
    expect(await settings(a).getByLabel("Relay URL").isVisible()).toBe(false);
    await shot("unpaired");
    await button(a, "Add computer or server").waitFor();
    await button(a, "Join network").waitFor();
    await button(a, "Create network").click();
    await a.getByLabel("Device name").fill("desktop");
    expect(await a.getByLabel("Relay URL").inputValue()).toBe(
      "wss://relay.inf.codes/v1",
    );
    await a.getByLabel("Relay URL").fill(url);
    await button(a, "Create").click();
    await button(a, "Join network").click();
    const profile = a.getByLabel("New profile name");
    for (const value of ["../invalid", "travel", "con"]) {
      await profile.fill(value);
      expect(await button(a, "Open new window").isDisabled()).toBe(true);
    }
    await profile.fill("work");
    await button(a, "Open new window").click();
    await profile.waitFor({ state: "hidden" });
    expect(launched).toEqual([{ name: "work" }]);
    await button(a, "Add computer or server").click();
    await button(a, "Server CLI").click();
    await a.getByLabel("New device name").fill("desktop");
    expect(await button(a, "Create invitation").isDisabled()).toBe(true);
    await a.getByLabel("New device name").fill("laptop");
    await shot("add-server");
    await button(a, "Create invitation").click();
    await settings(a)
      .getByText("bun apps/cli/index.ts devices join", { exact: true })
      .waitFor();
    await button(a, "Use the Inf app").click();
    await settings(a).getByText("Inf → Devices → Join network").waitFor();
    expect(await a.getByLabel("Invitation token").getAttribute("type")).toBe(
      "password",
    );
    await button(a, "Show invitation code").click();
    expect(await a.getByLabel("Invitation token").getAttribute("type")).toBe(
      "text",
    );
    await button(a, "Hide invitation code").click();
    const token = await a.getByLabel("Invitation token").inputValue();
    await b.bringToFront();
    await b.keyboard.press("ControlOrMeta+Shift+d");
    await button(b, "Join network").click();
    await b.getByLabel("Invitation token").fill(token);
    await button(b, "Join").click();
    const symbols = await settings(b)
      .locator("[data-pairing-emoji]")
      .innerText();
    expect(symbols.split(" ")).toHaveLength(7);
    expect(await settings(a).locator("[data-pairing-emoji]").innerText()).toBe(
      symbols,
    );
    for (const page of [a, b]) {
      await page.bringToFront();
      await settings(page).getByText("Full fingerprint").click();
    }
    const fingerprint = await settings(b).locator("code").innerText();
    expect(await settings(a).locator("code").innerText()).toBe(fingerprint);
    expect(await button(a, "Approve pairing").isDisabled()).toBe(true);
    await a.bringToFront();
    await a.getByRole("checkbox", { name: "The emoji match" }).click();
    await button(a, "Approve pairing").click();
    await button(b, "Use desktop").waitFor();
    const presence = settings(b).locator("[data-presence] svg");
    expect(await presence.count()).toBeGreaterThanOrEqual(3);
    for (const mark of await presence.all()) {
      const box = await mark.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(6);
      expect(box?.height).toBe(box?.width);
    }
    expect(await button(b, "Add computer or server").count()).toBe(0);
    expect(await button(b, "Connect phone").count()).toBe(0);
    await manage("laptop", "Rename");
    await a.getByLabel("Display name").fill("Рабочий ноут");
    await button(a, "Save name").click();
    await button(a, "Use Рабочий ноут").waitFor();
    await button(b, "Use this computer")
      .getByText("Рабочий ноут")
      .waitFor({ timeout: 12000 });
    await manage("Рабочий ноут", "Rename");
    await button(a, "Use ID").click();
    await button(a, "Save name").click();
    await button(a, "Use laptop").waitFor();
    await b.bringToFront();
    await button(b, "Close settings").click();
    await a.bringToFront();
    await button(a, "Use laptop").click();
    await button(a, "Open repository").waitFor();
    await laptop.useEchoFixture();
    await laptop.open("Laptop chat");
    await button(a, "Laptop chat").waitFor();
    expect(await message.inputValue()).toBe("");
    await message.fill("From another computer");
    await message.press("Enter");
    await b.getByText("Echo: From another computer", { exact: true }).waitFor();
    await a.getByText("Echo: From another computer", { exact: true }).waitFor();
    await message.fill("Laptop draft");
    await button(a, "Devices").click();
    await button(a, "Use laptop")
      .getByText("Online", { exact: true })
      .waitFor();
    await shot("connected");
    await button(a, "Use this computer").click();
    await button(a, "This computer chat").waitFor();
    expect(await message.inputValue()).toBe("Local draft");
    const { messages } = await owner.call("state.snapshot");
    expect(messages).toHaveLength(0);
    await button(a, "Devices").click();
    await button(a, "Use laptop").click();
    await button(a, "Laptop chat").waitFor();
    expect(await message.inputValue()).toBe("Laptop draft");
    await b.close();
    await laptop.stop();
    await button(a, "Devices").click();
    await button(a, "Use laptop")
      .getByText("Offline", { exact: true })
      .waitFor({ timeout: 15000 });
    await shot("offline");
    await button(a, "Use this computer").click();
    await button(a, "This computer chat").waitFor();
    expect(await message.inputValue()).toBe("Local draft");
    await button(a, "Devices").click();
    await manage("laptop", "Revoke access");
    await a
      .getByRole("dialog", { name: "Revoke access for laptop?" })
      .waitFor();
    await button(a, "Revoke access").click();
    await button(a, "Use laptop").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Device browser screenshots", home);
  } finally {
    await browser.close();
    await laptop.stop();
    await owner.stop();
    relay.kill();
    await relay.exited;
  }
}, 90_000);

test("a new network profile opens Devices at the invitation form", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  try {
    const page = browser.pages()[0];
    await connect(page, async (method, params) => {
      const result = await core.call(method, params);
      return method === "network.list"
        ? { ...result, joinOnOpen: true }
        : result;
    });
    await page.getByLabel("Invitation token").waitFor();
    expect(
      await page
        .getByRole("button", { name: "Join", exact: true })
        .isDisabled(),
    ).toBe(true);
    await page.getByRole("button", { name: "Cancel setup" }).click();
    await page.getByRole("button", { name: "Join network" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 15000);

test("unpaired mobile WebView opens the join prompt without local or owner controls", async () => {
  const { browser, connect, errors } = await desktopHarness();
  try {
    const page = browser.pages()[0];
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page, async (method) => {
      if (method === "network.list")
        return { configured: false, mobile: true, owner: false, peers: [] };
      throw Error("No node selected");
    });
    const dialog = page.getByRole("dialog", { name: "Devices" });
    await dialog.getByLabel("Invitation token").waitFor();
    expect(await dialog.getByText("Create network").count()).toBe(0);
    expect(
      await dialog.getByRole("button", { name: "Use this computer" }).count(),
    ).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);
