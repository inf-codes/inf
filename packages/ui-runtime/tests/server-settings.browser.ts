import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("open provider, Inf Control and task settings follow another client and protect edits", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const combo = (name: string) =>
    page.getByRole("combobox", { name, exact: true });
  const codex = "inf.provider-codex";
  const control = "inf.inf-control";
  let conflict = true;
  let probes = 0;
  let offline = false;
  let failedReads = 0;
  try {
    await core.useEchoFixture();
    const path = join(core.profile, "codex");
    await Bun.write(path, "#!/bin/sh\nexit 1\n");
    await chmod(path, 0o700);
    await core.call("binaries.bind", { plugin: codex, binary: "codex", path });
    await connect(page, async (method, params) => {
      if (
        offline &&
        (method === "events.list" || method === "state.snapshot")
      ) {
        failedReads++;
        throw Error("Offline");
      }
      if (method === "binaries.discover" || method === "binaries.list")
        probes++;
      if (
        method === "plugin.call" &&
        (params as { method: string }).method === "check"
      )
        throw Error("Must not start a CLI");
      if (
        conflict &&
        method === "plugin.call" &&
        (params as { method: string }).method === "setPreferences"
      ) {
        conflict = false;
        await core.plugin("inf.tasks", "setPreferences", {
          priority: "normal",
          expectedRevision: 1,
        });
      }
      return core.call(method, params);
    });
    await button("Settings").click();
    await button("Configure Codex").click();
    const input = page.getByLabel("Executable path");
    await combo("Model").waitFor();
    const initial = probes;
    await core.plugin(codex, "configure", {
      model: "custom-model",
      expectedRevision: 0,
    });
    await combo("Model").filter({ hasText: "custom-model" }).waitFor();
    await input.fill("unsaved path");
    await core.conversation("setDefaultProvider", {
      providerId: codex,
      expectedRevision: 1,
    });
    await combo("Default provider").filter({ hasText: "Codex" }).waitFor();
    expect(await input.inputValue()).toBe("unsaved path");
    expect(probes).toBe(initial);
    await button("Inf Control").click();
    const limit = combo("Message limit");
    const archive = page.getByRole("switch", {
      name: "Auto-archive worker chats",
    });
    await limit.waitFor();
    const old = await core.plugin(control, "overview");
    const updated = await core.plugin(control, "configure", {
      limit: 4,
      expectedRevision: old.revision,
    });
    await limit.filter({ hasText: "Up to 4 messages" }).waitFor();
    await limit.click();
    await page.getByRole("option", { name: "Up to 8 messages" }).click();
    await core.plugin(control, "configure", {
      limit: 16,
      expectedRevision: updated.revision,
    });
    await button("Reload settings").waitFor();
    expect(await limit.textContent()).toContain("8 messages");
    expect(await button("Change limit").isDisabled()).toBe(true);
    await button("Reload settings").click();
    await limit.filter({ hasText: "Up to 16 messages" }).waitFor();
    offline = true;
    await expect.poll(() => failedReads, { timeout: 5000 }).toBeGreaterThan(0);
    const current = await core.plugin(control, "overview");
    await core.plugin(control, "configure", {
      autoArchive: true,
      expectedRevision: current.revision,
    });
    offline = false;
    await expect.poll(() => archive.isChecked(), { timeout: 5000 }).toBe(true);
    await button("Close settings").click();
    await button("Automations").click();
    await button("Active").click();
    await button("Default priority").click();
    await button("Normal").waitFor();
    await core.plugin("inf.tasks", "setPreferences", {
      priority: "low",
      expectedRevision: 0,
    });
    const checked = (name: string) => button(name).getAttribute("aria-pressed");
    await expect.poll(() => checked("Low"), { timeout: 5000 }).toBe("true");
    await button("High").click();
    await page
      .getByText(/Default priority changed on another device/)
      .waitFor();
    await expect.poll(() => checked("Normal")).toBe("true");
    expect(await core.plugin("inf.tasks", "preferences")).toEqual({
      priority: "normal",
      revision: 2,
    });
    await button("High").click();
    await expect
      .poll(() => core.plugin("inf.tasks", "preferences"))
      .toEqual({ priority: "high", revision: 3 });
    expect((await core.call("state.snapshot")).turns).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 40_000);
