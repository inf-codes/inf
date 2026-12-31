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
    await connect(a, owner.call);
    await connect(b, laptop.call);
    const button = (tab: Page, name: string) =>
      tab.getByRole("button", { name, exact: true });
    const message = a.getByRole("textbox", { name: "Message", exact: true });
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      a.screenshot({ path: join(home, `${name}.png`), animations: "disabled" });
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
    await button(a, "Check connection").click();
    await settings(a)
      .getByText(/^Latency \d+ ms$/)
      .waitFor();
    await button(a, "Connect phone").waitFor();
    expect(await settings(a).getByLabel("Relay URL").isVisible()).toBe(false);
    await shot("unpaired");
    await settings(a).getByText("Network settings").click();
    await a.getByLabel("Device name").fill("desktop");
    expect(await a.getByLabel("Relay URL").inputValue()).toBe(
      "wss://relay.inf.codes/v1",
    );
    await a.getByLabel("Relay URL").fill(url);
    await button(a, "Create").click();
    await a.getByLabel("New device name").fill("laptop");
    await button(a, "Create invitation").click();
    const token = await a.getByLabel("Invitation token").inputValue();
    await b.keyboard.press("ControlOrMeta+Shift+d");
    await settings(b).getByText("Network settings").click();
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
    for (const page of [a, b])
      await settings(page).getByText("Full fingerprint").click();
    const fingerprint = await settings(b).locator("code").innerText();
    expect(await settings(a).locator("code").innerText()).toBe(fingerprint);
    expect(await button(a, "Approve pairing").isDisabled()).toBe(true);
    await a.getByRole("checkbox", { name: "The emoji match" }).click();
    await button(a, "Approve pairing").click();
    await button(b, "Use desktop").waitFor();
    await button(b, "Close settings").click();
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
    await button(a, "Revoke laptop").click();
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
}, 45000);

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
