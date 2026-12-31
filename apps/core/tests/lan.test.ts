import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { newProfile, root, start } from "./harness";

const plugin = "inf.local-network";
const off = { enabled: false, address: null };
const invite = { deviceId: "laptop", role: "node", lan: true };
const folder = join(root, "plugins/local-network");
const { server } = await readPlugin(folder);
const catalog = join(newProfile(), "catalog.json");
await Bun.write(
  catalog,
  JSON.stringify([
    await buildServer(folder, server),
    {
      manifest: {
        id: "fixture.proxy",
        version: "1.0.0",
        entries: { server: "server.js" },
        methods: ["call"],
        permissions: ["rpc:inf.local-network/configure"],
      },
      source: `export default (_, {op, args}) => JSON.parse(__infCall(op, JSON.stringify(args)))`,
    },
  ]),
);

test("LAN is off by default and cannot be enabled through another plugin", async () => {
  const core = start(newProfile(), catalog);
  try {
    expect(await core.plugin(plugin, "status")).toEqual(off);
    await expect(
      core.plugin(plugin, "configure", { enabled: true }),
    ).rejects.toMatchObject({ code: "owner_required" });
    await core.call("network.create", {
      deviceId: "desk",
      relayUrl: "ws://127.0.0.1:1/v1",
    });
    for (const [op, args] of [
      ["lan.configure", { enabled: true }],
      ["rpc.call", { plugin, method: "configure", params: { enabled: true } }],
    ]) {
      expect(
        await core.plugin("fixture.proxy", "call", { op, args }),
      ).toMatchObject({
        ok: false,
        error: { code: "permission_denied" },
      });
    }
    await expect(
      core.plugin(plugin, "configure", { enabled: true, port: 8080 }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await expect(core.call("network.invite", invite)).rejects.toMatchObject({
      code: "lan_disabled",
    });
    expect(await core.call("network.list")).not.toHaveProperty("lanAddress");
  } finally {
    await core.stop();
  }
});

// Opt in only on a trusted LAN. This test opens a real private listener.
test.skipIf(!process.env.INF_TEST_LAN_IP)(
  "LAN connects an approved node without a public relay, survives restart, and closes on disable",
  async () => {
    const profile = newProfile();
    let owner = start(profile, catalog);
    const laptop = start(newProfile(), catalog);
    const configure = (enabled: boolean) =>
      owner.plugin(plugin, "configure", { enabled });
    const remote = (method: string, params = {}) =>
      laptop.call("network.call", {
        peer: "desk",
        method: "plugin.call",
        params: { plugin, method, params },
      });
    const connected = () =>
      expect.poll(
        async () => (await laptop.call("network.list")).peers[0]?.online,
        { timeout: 7500 },
      );
    try {
      const relayUrl = "ws://127.0.0.1:1/v1";
      await owner.call("network.create", { deviceId: "desk", relayUrl });
      const status = await configure(true);
      expect(status.enabled).toBe(true);
      expect(new URL(status.address).hostname).toBe(
        process.env.INF_TEST_LAN_IP,
      );
      expect(await owner.call("network.list")).toMatchObject({
        lanAddress: status.address,
        relayUrl,
        relayConnected: false,
      });
      const { id, token } = await owner.call("network.invite", invite);
      const { fingerprint } = await laptop.call("network.join", { token });
      await owner.call("network.approve", { id, fingerprint });
      await connected().toBe(true);
      expect(await remote("status")).toEqual(status);
      await expect(
        remote("configure", { enabled: false }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      await owner.stop();
      owner = start(profile, catalog);
      expect((await owner.call("network.list")).lanAddress).toBe(
        status.address,
      );
      await connected().toBe(true);
      expect(await configure(false)).toEqual(off);
      await connected().toBe(false);
      expect(await configure(true)).toEqual(status);
      await connected().toBe(true);
      await owner.call("plugins.enable", { id: plugin, enabled: false });
      await connected().toBe(false);
      expect(await owner.call("network.list")).not.toHaveProperty("lanAddress");
      await owner.call("plugins.enable", { id: plugin, enabled: true });
      expect(await owner.plugin(plugin, "status")).toEqual(off);
      // Replacing a trusted package with one that lost its permission
      // must not silently restore a listener or carry consent forward.
      expect(await configure(true)).toEqual(status);
      await owner.stop();
      const reduced = await Bun.file(catalog).json();
      reduced[0].manifest.permissions = [];
      const reducedCatalog = join(newProfile(), "reduced.json");
      await Bun.write(reducedCatalog, JSON.stringify(reduced));
      owner = start(profile, reducedCatalog);
      expect(await owner.call("network.list")).not.toHaveProperty("lanAddress");
      await expect(owner.plugin(plugin, "status")).rejects.toMatchObject({
        code: "permission_denied",
      });
      await owner.stop();
      owner = start(profile, catalog);
      expect(await owner.plugin(plugin, "status")).toEqual(off);
    } finally {
      await owner.stop();
      await laptop.stop();
    }
  },
  35000,
);
