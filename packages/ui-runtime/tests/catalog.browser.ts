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
      id: `chat-${index}`,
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
  const wireId = "gpt-6.3-astra";
  const name = "GPT-6.3-Astra";
  const first = Promise.withResolvers<void>();
  const rebind = Promise.withResolvers<void>();
  async function expectLabel(label: string) {
    expect(await trigger.innerText()).toBe(label);
    for (const prop of ["title", "aria-description"]) {
      const description = await trigger.getAttribute(prop);
      expect(description).toContain(label);
      expect(description).not.toContain(wireId);
    }
  }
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
      if (params.method === "preferences")
        return { model: wireId, revision: 0 };
      if (params.method === "check") {
        const serial = ++calls;
        if (serial === 1) await first.promise;
        if (serial === 2) await gate.promise;
        if (serial === 4) await rebind.promise;
        return {
          connected: true,
          signedIn: true,
          models: [
            { id: "other", name: "Provider default", default: true },
            {
              id: wireId,
              name:
                serial === 1 ? name : serial === 5 ? wireId : `Model ${serial}`,
              default: false,
            },
          ],
        };
      }
      return [];
    });
    await button("Read only").waitFor();
    await trigger.click();
    await page.getByText("Loading models…", { exact: true }).waitFor();
    await expectLabel("Codex");
    first.resolve();
    const rows = page.locator("[data-model-position]");
    await rows.filter({ hasText: name }).waitFor();
    await expectLabel(name);
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox").waitFor({ state: "hidden" });
    await button("First chat").click();
    await trigger.filter({ hasText: name }).waitFor();
    await trigger.click();
    await rows.filter({ hasText: name }).waitFor();
    expect(calls).toBe(1);
    await button("Refresh models").click();
    await page
      .locator('button[aria-label="Refresh models"]:disabled')
      .waitFor();
    expect(
      await rows.filter({ hasText: name }).getAttribute("aria-pressed"),
    ).toBe("true");
    await expectLabel(name);
    gate.resolve();
    await rows.filter({ hasText: "Model 2" }).waitFor();
    await expectLabel("Model 2");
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
    await expect.poll(() => calls).toBe(4);
    await expectLabel("Codex");
    rebind.resolve();
    await trigger.filter({ hasText: "Model 4" }).waitFor();
    expect(calls).toBe(4);
    await trigger.click();
    await button("Refresh models").click();
    await rows.filter({ hasText: wireId }).waitFor();
    await expectLabel("Codex");
    await button("Refresh models").click();
    await rows.filter({ hasText: "Model 6" }).click();
    await page.getByRole("searchbox").waitFor({ state: "hidden" });
    await expectLabel("Model 6");
    // An explicit choice also has a stored local name. Refresh should win.
    await trigger.click();
    await button("Refresh models").click();
    await rows.filter({ hasText: "Model 7" }).waitFor();
    await expectLabel("Model 7");
    expect(calls).toBe(7);
    expect(errors).toEqual([]);
  } finally {
    first.resolve();
    rebind.resolve();
    gate.resolve();
    await browser.close();
  }
}, 30000);
