import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("an open voice page follows downloads started from a phone without a chat event", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const page = desktop.browser.pages()[0];
  const phone = mobile.page;
  const core = start();
  const model = "whisper-tiny";
  let received = 0;
  let downloads = 0;
  const unexpected: string[] = [];
  async function call(method: string, params: object, remote = false) {
    if (method === "voice.models")
      return {
        models: [
          {
            id: model,
            name: "Whisper Tiny",
            licence: "Apache-2.0",
            bytes: 100,
            received,
            status: !downloads
              ? "available"
              : received < 100
                ? "downloading"
                : "ready",
          },
        ],
      };
    if (method === "voice.download" && remote) {
      expect(params).toEqual({ model });
      downloads++;
      received = 25;
      return { ok: true };
    }
    if (method.startsWith("voice.")) {
      unexpected.push(method);
      throw Error("No recorder, provider, or local download allowed");
    }
    return core.call(method, params);
  }
  try {
    await desktop.connect(page, call);
    await mobile.connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const rpc = params as { peer: string; method: string; params: object };
      if (rpc.peer !== "desktop") throw Error("Wrong computer");
      return call(rpc.method, rpc.params, true);
    });
    for (const view of [page, phone]) {
      await view.getByRole("button", { name: "Settings", exact: true }).click();
      await view
        .getByRole("button", { name: "Voice input", exact: true })
        .click();
      await view.getByRole("tab", { name: "Local", exact: true }).click();
      await view
        .getByRole("button", { name: "Download Whisper Tiny" })
        .waitFor();
    }
    const progress = page.getByRole("progressbar");
    await phone.getByRole("button", { name: "Download Whisper Tiny" }).tap();
    await phone.getByText("25%", { exact: true }).waitFor();
    await page.getByText("25%", { exact: true }).waitFor();
    expect(await progress.getAttribute("value")).toBe("25");
    // Watching the host's transfer must not depend on the local mic mode.
    await page.getByRole("tab", { name: "Off", exact: true }).click();
    received = 65;
    await page.getByText("65%", { exact: true }).waitFor();
    expect(await progress.getAttribute("value")).toBe("65");
    received = 100;
    await progress.waitFor({ state: "detached" });
    await page.getByRole("tab", { name: "Local", exact: true }).click();
    await page.getByRole("button", { name: "Selected Whisper Tiny" }).waitFor();
    await phone
      .getByRole("button", { name: "Selected Whisper Tiny" })
      .waitFor();
    const language = "Whisper dictation language";
    await phone.getByLabel(language).tap();
    await phone.getByRole("option", { name: "Русский" }).tap();
    await page.getByLabel(language).getByText("Русский").waitFor();
    await page.getByLabel(language).click();
    await page.getByRole("option", { name: "English" }).click();
    await phone.getByLabel(language).getByText("English").waitFor();
    const { values } = await core.plugin("inf.preferences", "read");
    expect(JSON.parse(values["inf.codes.voice.model"])).toEqual({
      model,
      language: "en",
    });
    expect(downloads).toBe(1);
    expect(unexpected).toEqual([]);
    expect(desktop.errors).toEqual([]);
    expect(mobile.errors).toEqual([]);
  } finally {
    await desktop.browser.close();
    await mobile.browser.close();
    await core.stop();
  }
}, 30_000);
