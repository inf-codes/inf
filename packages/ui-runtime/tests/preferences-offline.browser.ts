import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness, startRelay } from "./browser";

const preferences = "inf.preferences";
const theme = "inf.codes.theme";
const code = "inf.codes.codeScheme";

test("offline edits merge on reconnect and stay on the selected computer", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const palette = (mode: string, scheme: string) =>
    page
      .locator(`html[data-theme="${mode}"][data-code-theme="${scheme}"]`)
      .waitFor();
  const relay = startRelay();
  const desktop = start();
  const laptop = start();
  try {
    const relayUrl = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    expect(relayUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    await desktop.call("network.create", { deviceId: "desktop", relayUrl });
    const { token, id } = await desktop.call("network.invite", {
      deviceId: "laptop",
      role: "node",
    });
    const { fingerprint } = await laptop.call("network.join", { token });
    await desktop.call("network.approve", { id, fingerprint });
    await expect
      .poll(async () => (await desktop.call("network.list")).peers[0]?.online, {
        timeout: 8000,
      })
      .toBe(true);

    const local = await desktop.plugin(preferences, "patch", {
      expectedRevision: 0,
      changes: { [theme]: "light", [code]: "light-plus" },
    });
    const remote = await laptop.plugin(preferences, "patch", {
      expectedRevision: 0,
      changes: { [theme]: "dark", [code]: "dark-plus" },
    });
    // Drop the transport only for this WebView. The other computer can still
    // accept edits from a second client while this one has no route to it.
    let offline = false;
    let pollFailed = false;
    let blockedReads = 0;
    await connect(page, async (method, params) => {
      if (offline && method === "network.call") {
        const request = params as {
          method: string;
          params?: { plugin?: string; method?: string };
        };
        if (request.method === "events.list") pollFailed = true;
        if (
          request.params?.plugin === preferences &&
          request.params.method === "read"
        )
          ++blockedReads;
        throw Error("Laptop offline");
      }
      return desktop.call(method, params);
    });
    await palette("light", "light-plus");
    await button("Devices").click();
    await button("Use laptop").click();
    await palette("dark", "dark-plus");
    await button("Settings").click();
    await button("Appearance").click();
    offline = true;
    await expect.poll(() => pollFailed).toBe(true);
    blockedReads = 0;
    await button("OLED").click();
    await palette("oled", "dark-plus");
    await expect.poll(() => blockedReads).toBeGreaterThan(0);
    expect(await laptop.plugin(preferences, "read")).toEqual(remote);

    await laptop.plugin(preferences, "patch", {
      expectedRevision: remote.revision,
      changes: { [code]: "dracula" },
    });
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await palette("oled", "dracula");
    expect(await laptop.plugin(preferences, "read")).toEqual({
      revision: 3,
      values: { [theme]: "oled", [code]: "dracula" },
    });

    // Leaving the offline laptop must never replay its pending edit on desktop.
    offline = true;
    blockedReads = 0;
    await button("Dark").click();
    await palette("dark", "dracula");
    await expect.poll(() => blockedReads).toBeGreaterThan(0);
    await button("General").click();
    await page.locator("#interface-language").click();
    await page.getByRole("option", { name: "Русский", exact: true }).click();
    await page.locator('html[lang="ru"]').waitFor();
    await button("Устройства").click();
    await button("Использовать этот компьютер").click();
    await page.locator('html[lang^="en"]').waitFor();
    await palette("light", "light-plus");
    offline = false;
    await button("Devices").click();
    await button("Use laptop").click();
    await palette("dark", "dracula");
    await page.locator('html[lang="ru"]').waitFor();
    await expect
      .poll(() => laptop.plugin(preferences, "read", { includeLocale: true }), {
        timeout: 8000,
      })
      .toEqual({
        revision: 4,
        values: {
          [theme]: "dark",
          [code]: "dracula",
          "inf.codes.locale": "ru",
        },
      });
    expect(
      await desktop.plugin(preferences, "read", { includeLocale: true }),
    ).toEqual(local);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await laptop.stop();
    await desktop.stop();
    relay.kill();
    await relay.exited;
  }
}, 35_000);
