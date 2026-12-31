import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("a cold-start tap opens the requested remote chat even when another chat is newer", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const local = start();
  const remote = start();
  try {
    const page = browser.pages()[0];
    await local.open("Local");
    const { chat } = await remote.open("Requested");
    await remote.open("Newest");
    const { identity } = await local.call("state.snapshot");
    const { identity: destination } = await remote.call("state.snapshot");
    const target = {
      id: "a".repeat(32),
      nodeId: destination.nodeId,
      chatId: chat.id,
    };
    await page.addInitScript(
      (key) => localStorage.setItem(key, "laptop"),
      `inf.push-notifications:route:${identity.networkId}:${target.nodeId}`,
    );
    let taken = false;
    const peers: string[] = [];
    await connect(page, async (method, params) => {
      if (method === "notifications.status") return { permission: "denied" };
      if (method === "notifications.take") {
        if (taken) return null;
        taken = true;
        return target;
      }
      if (method === "network.list")
        return {
          configured: true,
          deviceId: "desktop",
          peers: [{ deviceId: "laptop", role: "node", online: true }],
        };
      if (method === "network.call") {
        const request = params as {
          peer: string;
          method: string;
          params: object;
        };
        peers.push(request.peer);
        return remote.call(request.method, request.params);
      }
      return local.call(method, params);
    });
    await page
      .getByRole("heading", { name: "Requested", exact: true })
      .waitFor();
    expect(taken).toBe(true);
    expect(new Set(peers)).toEqual(new Set(["laptop"]));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await Promise.all([local.stop(), remote.stop()]);
  }
}, 30000);
