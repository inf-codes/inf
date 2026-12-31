import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import { createClient } from "../../../apps/mobile/bridge";
import { desktopHarness, startRelay } from "./browser";
import { mobileHarness, nativeClient } from "./mobile-harness";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const titles = (page: Page) =>
  page.getByRole("switch", { name: "Automatic titles" });
const limit = (page: Page) => page.getByLabel("Context limit in characters");

test("open Chat suggestions settings sync across the relay while preserving unsaved edits", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const page = desktop.browser.pages()[0];
  const phone = mobile.page;
  const relay = startRelay();
  const core = start();
  const native = nativeClient();
  const client = createClient(native);
  const provider = "inf.provider-codex";
  const settings = () => core.plugin(provider, "assistSettings");
  try {
    const relayUrl = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    expect(relayUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    // Enable the actual settings RPC without a developer's Codex account.
    const path = join(core.profile, "codex");
    await Bun.write(path, "#!/bin/sh\nexit 1\n");
    await chmod(path, 0o700);
    await core.call("binaries.bind", {
      plugin: provider,
      binary: "codex",
      path,
    });
    await core.call("network.create", { deviceId: "desktop", relayUrl });
    const { token, id } = await core.call("network.invite", {
      deviceId: "duo",
      role: "client",
    });
    const { fingerprint } = await client.join(token);
    await core.call("network.approve", { id, fingerprint });
    await expect.poll(() => client.snapshot().phase).toBe("connected");
    await desktop.connect(page, core.call);
    let requestId = 0;
    await mobile.connect(async (method, params) => {
      const reply = await client.send(
        JSON.stringify({ id: ++requestId, method, params }),
      );
      if (reply.error) throw Error(reply.error);
      return reply.result;
    });
    for (const view of [page, phone]) {
      view.setDefaultTimeout(10_000);
      await button(view, "Settings").click();
      await button(view, "Chat suggestions").click();
      expect(await titles(view).isChecked()).toBe(false);
    }

    await titles(phone).tap();
    await button(phone, "Save changes").tap();
    await expect.poll(settings).toMatchObject({ titles: true, revision: 1 });
    await expect
      .poll(() => titles(page).isChecked(), { timeout: 8000 })
      .toBe(true);

    await limit(page).fill("16000");
    await button(page, "Save changes").click();
    await expect.poll(settings).toMatchObject({ limit: 16000, revision: 2 });
    await expect
      .poll(() => limit(phone).inputValue(), { timeout: 8000 })
      .toBe("16000");

    await limit(page).fill("24000");
    await limit(phone).fill("32000");
    await titles(phone).tap();
    await button(phone, "Save changes").tap();
    await expect
      .poll(settings)
      .toMatchObject({ titles: false, limit: 32000, revision: 3 });
    const reload = button(page, "Reload settings");
    await reload.waitFor();
    expect(await limit(page).inputValue()).toBe("24000");
    expect(await button(page, "Save changes").isDisabled()).toBe(true);
    await reload.click();
    await expect.poll(() => limit(page).inputValue()).toBe("32000");
    await reload.waitFor({ state: "hidden" });
    expect(await titles(page).isChecked()).toBe(false);
    expect(await button(page, "Save changes").isDisabled()).toBe(true);
    expect(desktop.errors).toEqual([]);
    expect(mobile.errors).toEqual([]);
  } finally {
    await desktop.browser.close();
    await mobile.browser.close();
    native.worker.kill();
    await native.worker.exited;
    await core.stop();
    relay.kill();
    await relay.exited;
  }
}, 60_000);
