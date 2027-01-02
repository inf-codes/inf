import { expect, test } from "bun:test";
import { version as clientVersion } from "../../../package.json";
import { Client, errorMessage, LocalViews, Registry } from "../src";

async function setup(publisher = "pinned", localOnly = false) {
  const registry = new Registry("inf.workbench");
  const views = new LocalViews(registry, publisher, async () => []);
  const rows = ["Git", "GitHub", "Memory"].map((name) => {
    const id = `inf.${name.toLowerCase()}`;
    views.register(
      {
        id,
        name,
        version: "1.0.0",
        unified: true,
        permissions: [],
        serverPermissions: [],
        requires: { uiApi: "^1.0.0", slots: [] },
      },
      () => {},
    );
    return {
      id,
      enabled: true,
      bundled: true,
      unified: true,
      bundledVersion: name === "Memory" ? "1.0.0" : "1.0.1",
      version: undefined as string | undefined,
    };
  });
  const requests: unknown[] = [];
  const listings: unknown[] = [];
  const host = { online: true, revision: 1, catalogAvailable: true };
  const client = new Client(async (method, params) => {
    if (!host.online) throw Error("Offline");
    if (method === "state.snapshot")
      return {
        identity: { nodeId: "desktop" },
        viewsRevision: host.revision,
        ...(localOnly && {
          official: { active: 0, localOnly, refreshIntervalSeconds: 0 },
        }),
      };
    if (method === "views.list") {
      listings.push(params);
      if (!host.catalogAvailable) throw Error("Catalog unavailable");
      return { views: rows, revision: host.revision };
    }
    if (method === "views.get") {
      requests.push(params);
      throw { code: "io_error", message: "Catalog unavailable" };
    }
    throw Error(`Unexpected request: ${method}`);
  });
  await client.refresh();
  const disconnect = views.connect(client);
  return {
    rows,
    views,
    requests,
    listings,
    registry,
    disconnect,
    client,
    host,
  };
}

test("a local-only computer gets the app version on both catalog requests", async () => {
  const { rows, views, requests, listings, disconnect } = await setup(
    "pinned",
    true,
  );
  try {
    rows[0].version = "1.0.1";
    await expect(views.scan()).rejects.toThrow("inf.git: Catalog unavailable");
    expect(listings).toContainEqual({ clientVersion });
    expect(requests).toContainEqual({
      id: "inf.git",
      version: "1.0.1",
      unified: true,
      clientVersion,
    });
  } finally {
    disconnect();
  }
});

test("reconnect only preserves bundled pages from the same confirmed catalog", async () => {
  const { rows, views, registry, disconnect, client, host } = await setup();
  for (const row of rows) row.bundledVersion = "1.0.0";
  async function reconnect() {
    host.online = false;
    await client.refresh();
    host.online = true;
    await client.refresh();
    await expect(views.scan()).rejects.toThrow("Catalog unavailable");
  }
  try {
    await views.scan();
    expect(registry.enabled("inf.memory")).toBe(true);
    host.catalogAvailable = false;
    await reconnect();
    expect(registry.enabled("inf.memory")).toBe(true);
    host.revision++;
    await reconnect();
    expect(registry.enabled("inf.memory")).toBe(false);
    host.catalogAvailable = true;
    await views.scan();
    expect(registry.enabled("inf.memory")).toBe(true);
  } finally {
    disconnect();
  }
});

test("a server upgrade without matching signed views names affected plugins and recovers after versions match", async () => {
  const { rows, views, requests, registry, disconnect } = await setup();
  try {
    await expect(views.scan()).rejects.toThrow("Plugin versions don't match");
    expect(views.notice).toContain("Git (UI 1.0.0, server 1.0.1)");
    expect(views.notice).toContain("GitHub (UI 1.0.0, server 1.0.1)");
    expect(views.notice).not.toContain("Memory");
    expect(requests).toEqual([]);
    expect(registry.enabled("inf.git")).toBe(false);
    expect(registry.enabled("inf.memory")).toBe(true);

    for (const row of rows) row.bundledVersion = "1.0.0";
    await views.scan();
    expect(views.notice).toBe("");
    expect(registry.enabled("inf.git")).toBe(true);
    expect(registry.enabled("inf.github")).toBe(true);
  } finally {
    disconnect();
  }
});

test("advertised releases are requested by exact version and native errors remain readable", async () => {
  const { rows, views, requests, registry, disconnect } = await setup();
  try {
    rows[0].version = "1.0.1";
    rows[1].enabled = false;
    await expect(views.scan()).rejects.toThrow("inf.git: Catalog unavailable");
    expect(requests).toContainEqual({
      id: "inf.git",
      version: "1.0.1",
      unified: true,
    });
    expect(views.notice).toBe("inf.git: Catalog unavailable");
    expect(registry.enabled("inf.git")).toBe(false);
    expect(registry.enabled("inf.github")).toBe(false);
  } finally {
    disconnect();
  }
});

test("an unpinned client never loads mismatched code or silently enables it", async () => {
  const { views, requests, registry, disconnect } = await setup("");
  try {
    await expect(views.scan()).rejects.toThrow("Plugin versions don't match");
    expect(requests).toEqual([]);
    expect(registry.enabled("inf.git")).toBe(false);
  } finally {
    disconnect();
  }
});

test("bridge errors never stringify a plain object or expose arbitrary fields", () => {
  expect(errorMessage({ code: "peer_offline" })).toBe("peer_offline");
  expect(errorMessage({ message: {}, payload: "private" })).toBe(
    "Request failed",
  );
  expect(errorMessage(Error("Timeout"))).toBe("Timeout");
  expect(errorMessage("Timeout")).toBe("Timeout");
});
