import { expect, test } from "bun:test";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("configured models are warm across chats and Settings, keep rows during refresh and follow a rebind", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const id = "inf.provider-codex";
  const provider = { id, name: "Codex" };
  const state: Snapshot = {
    identity: { networkId: "mesh", nodeId: "mac", deviceId: "desktop" },
    projects: [{ id: "repo", path: "/repo", name: "Atlas" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/repo" }],
    chats: ["First chat", "Second chat"].map((title, index) => ({
      id: "chat-" + index,
      title,
      workspaceId: "ws",
      revision: 1,
    })),
    plugins: [
      {
        id,
        provider,
        version: "1",
        enabled: true,
        required: false,
        configured: true,
        bindingRevision: 1,
        permissions: [],
      },
    ],
    turns: [],
    messages: [],
    cursor: 1,
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const trigger = page.locator("[data-chat-model]");
  let calls = 0;
  const gate = Promise.withResolvers<void>();
  try {
    await connect(page, async (method, payload) => {
      const params = payload as { after: number; method?: string };
      if (method === "state.snapshot") return state;
      if (method === "events.list")
        return params.after < state.cursor ? [{ seq: state.cursor }] : [];
      if (method === "network.list")
        return { ...state.identity, peers: [], configured: false, owner: true };
      if (method === "binaries.list")
        return [
          {
            plugin: id,
            version: "1",
            bindingRevision: 1,
            binary: "codex",
            path: "/bin/codex",
            suggested: null,
            configured: true,
            operations: {},
          },
        ];
      if (method !== "plugin.call") return [];
      if (params.method === "getProvider")
        return { providerId: id, revision: 0, defaultRevision: 0 };
      if (params.method === "preferences") return { model: "", revision: 0 };
      if (params.method === "check") {
        const serial = ++calls;
        if (serial === 2) await gate.promise;
        return {
          connected: true,
          signedIn: true,
          models: [
            { id: "model-" + serial, name: "Model " + serial, default: true },
          ],
        };
      }
      return [];
    });
    await trigger.filter({ hasText: "Model 1" }).waitFor();
    await button("First chat").click();
    await trigger.filter({ hasText: "Model 1" }).waitFor();
    await trigger.click();
    const rows = page.locator("[data-model-position]");
    await rows.filter({ hasText: "Model 1" }).waitFor();
    expect(calls).toBe(1);
    await button("Refresh models").click();
    await page
      .locator('button[aria-label="Refresh models"]:disabled')
      .waitFor();
    expect(await rows.first().innerText()).toContain("Model 1");
    gate.resolve();
    await rows.filter({ hasText: "Model 2" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox").waitFor({ state: "hidden" });
    await button("Settings").click();
    await button("Configure Codex").click();
    const models = page.getByRole("combobox", { name: "Model", exact: true });
    await models.waitFor();
    expect(await models.isEnabled()).toBe(true);
    expect(calls).toBe(2);
    await button("Check connection").click();
    await button("Check connection").waitFor();
    await button("Close settings").click();
    await trigger.filter({ hasText: "Model 3" }).waitFor();
    expect(calls).toBe(3);
    state.plugins[0].bindingRevision = 2;
    state.cursor++;
    await trigger.filter({ hasText: "Model 4" }).waitFor();
    expect(calls).toBe(4);
    expect(errors).toEqual([]);
  } finally {
    gate.resolve();
    await browser.close();
  }
}, 30000);
