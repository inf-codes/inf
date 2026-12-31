import { expect, test } from "bun:test";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("plugin skills follow the selected node and coexist with native skills and commands", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const codex = "inf.provider-codex";
  const claude = "inf.provider-claude";
  const acp = "inf.provider-acp";
  const control = {
    id: "inf.inf-control",
    enabled: true,
    version: "1.0.0",
    permissions: [],
    skills: [{ name: "delegate", description: "Поручить задачу агенту" }],
  };
  const state: Snapshot = {
    identity: { networkId: "team", nodeId: "desktop", deviceId: "desktop" },
    cursor: 1,
    projects: [{ id: "repo", name: "Sample", path: "/Sample" }],
    workspaces: [{ id: "ws", projectId: "repo", path: "/Sample" }],
    chats: [{ id: "chat", workspaceId: "ws", title: "Desktop", revision: 1 }],
    turns: [],
    messages: [],
    plugins: [
      ...[
        [codex, "Codex"],
        [claude, "Claude Code"],
        [acp, "ACP"],
      ].map(([id, name]) => ({
        id,
        version: "1.0.0",
        permissions: [],
        provider: { id, name },
      })),
      control,
      { ...control, id: "studio.hidden", enabled: false },
      {
        ...control,
        id: "studio.tools",
        skills: [{ name: "delegate", description: "Send to a worker" }],
      },
    ],
  };
  const laptop = structuredClone(state);
  laptop.identity.nodeId = laptop.identity.deviceId = "laptop";
  laptop.chats[0].title = "Laptop";
  laptop.plugins = laptop.plugins.filter((p) => p.provider);
  laptop.plugins.push({ ...control, id: "studio.laptop" });

  let provider = codex;
  let fail = true;
  const calls: string[] = [];
  async function rpc(
    node: Snapshot,
    method: string,
    params: object,
  ): Promise<unknown> {
    if (method === "network.list")
      return {
        ...state.identity,
        owner: true,
        configured: true,
        peers: [{ role: "node", deviceId: "laptop", online: true }],
      };
    if (method === "network.call") {
      const call = params as { peer: string; method: string; params: object };
      if (call.peer !== "laptop") throw Error("Unexpected host");
      return rpc(laptop, call.method, call.params);
    }
    if (method === "state.snapshot") return node;
    if (method === "events.list")
      return (params as { after: number }).after < node.cursor
        ? [{ seq: node.cursor }]
        : [];
    if (method === "views.list") return { views: [], revision: 0 };
    if (method !== "plugin.call") return [];
    const call = params as { plugin: string; method: string };
    if (call.method === "getProvider")
      return { providerId: provider, revision: node.cursor };
    if (call.method === "skills") {
      calls.push(`${node.identity.nodeId}/${call.plugin}`);
      if (fail) throw Error("Native skill lookup unavailable");
      return [{ name: "review", description: "Review local changes" }];
    }
    if (call.method === "preferences") return { model: "", revision: 0 };
    if (call.method === "catalog")
      return {
        models: [],
        commands: [{ name: "/diagnose", description: "Inspect a service" }],
      };
    if (call.method === "check") return { models: [] };
    return [];
  }
  try {
    await connect(page, (method, params) => rpc(state, method, params));
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const choice = (name: RegExp) => page.getByRole("button", { name });
    const delegate = choice(/\$inf\.inf-control:delegate/);
    const review = choice(/Review local changes/);
    const model = (name: string) =>
      page.locator(`[data-chat-model][title*="${name}"]`);
    await model("Codex").waitFor();
    await input.fill("Please $");
    await expect.poll(() => calls.length).toBe(1);
    await delegate.waitFor();
    expect(await choice(/studio\.hidden/).count()).toBe(0);
    await choice(/Send to a worker/).click();
    expect(await input.inputValue()).toBe("Please $studio.tools:delegate ");

    fail = false;
    await input.fill("$rev");
    await review.waitFor();
    await input.press("Tab");
    expect(await input.inputValue()).toBe("$review ");
    fail = true;
    await input.fill("$");
    await review.waitFor();
    await expect.poll(() => calls.length).toBe(3);
    await input.fill("Now /ПОРУЧИТЬ");
    await page
      .getByRole("group", { name: "Message actions" })
      .getByRole("button", { name: /\$inf\.inf-control:delegate/ })
      .waitFor();
    await input.press("Enter");
    expect(await input.inputValue()).toBe("Now $inf.inf-control:delegate ");

    provider = claude;
    state.cursor++;
    await model("Claude Code").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await input.fill("/skill");
    await choice(/Use a plugin skill/).click();
    await delegate.waitFor();
    expect(await review.count()).toBe(0);
    control.enabled = false;
    state.cursor++;
    await delegate.waitFor({ state: "detached" });
    await choice(/Send to a worker/).click();
    expect(await input.inputValue()).toBe("$studio.tools:delegate ");
    control.enabled = true;
    provider = acp;
    state.cursor++;
    await model("ACP").waitFor();
    await input.fill("/inf.inf-control:del");
    await delegate.click();
    expect(await input.inputValue()).toBe("$inf.inf-control:delegate ");
    await input.fill("/diag");
    // Select all immediately after accepting a suggestion, before the next
    // animation frame can move the caret. The replacement must stay selected.
    await input.evaluate((field: HTMLTextAreaElement) => {
      window.addEventListener(
        "click",
        () => queueMicrotask(() => field.select()),
        {
          once: true,
        },
      );
    });
    await choice(/Inspect a service/).click();
    expect(await input.inputValue()).toBe("/diagnose ");
    expect(
      await input.evaluate(async (field: HTMLTextAreaElement) => {
        await new Promise(requestAnimationFrame);
        return field.value.slice(field.selectionStart, field.selectionEnd);
      }),
    ).toBe("/diagnose ");
    expect(calls).toEqual(Array(3).fill("desktop/inf.provider-codex"));

    await page.setViewportSize({ width: 1200, height: 800 });
    provider = codex;
    await button("Devices").click();
    await button("Use laptop").click();
    await button("Laptop").waitFor();
    await model("Codex").waitFor();
    await input.fill("$");
    await choice(/\$studio\.laptop:delegate/).waitFor();
    await expect.poll(() => calls.at(-1)).toBe("laptop/inf.provider-codex");
    expect(await review.count()).toBe(0);
    expect(await delegate.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
