import { expect, test } from "bun:test";
import { join } from "node:path";
import { newProfile, start, target } from "./harness";

test("unconfigured Core has no public device labels and cannot rename", async () => {
  const core = start();
  try {
    const identity = await core.call("network.list");
    expect(identity.configured).toBe(false);
    expect(identity).not.toHaveProperty("displayName");
    expect(await core.call("network.names")).toEqual({});
    await expect(
      core.call("network.rename", {
        deviceId: identity.deviceId,
        name: "Study",
      }),
    ).rejects.toMatchObject({ code: "not_paired" });
  } finally {
    await core.stop();
  }
});

test.skipIf(process.platform === "win32")(
  "owner labels persist, are read-only over Relay and never follow a recycled device ID",
  async () => {
    const executable = join(target, "debug", "inf-relay");
    const relay = Bun.spawn([executable, "serve", "127.0.0.1:0"], {
      stdout: "pipe",
      stderr: "inherit",
    });
    const url = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    const desk = newProfile(),
      server = newProfile();
    const result = Bun.spawnSync([
      executable,
      "provision",
      url,
      `node:desk=${desk}`,
      `node:server=${server}`,
      `client:phone=${newProfile()}`,
    ]);
    expect(result.exitCode).toBe(0);
    let owner = start(desk);
    const peer = start(server);
    const rename = (deviceId: string, name: unknown) =>
      owner.call("network.rename", { deviceId, name });
    const remote = (method: string, params = {}) =>
      peer.call("network.call", { peer: "desk", method, params });
    try {
      const { networkId, nodeId } = await owner.call("network.list");
      const ownerName = "Рабочий стол 🖥️";
      const names = { desk: ownerName, server: "Сборка", phone: "Duo" };
      await rename("desk", `  ${ownerName}  `);
      await rename("server", names.server);
      const list = await rename("phone", names.phone);
      expect(list).toMatchObject({
        deviceId: "desk",
        displayName: ownerName,
        nodeId,
        networkId,
        owner: true,
      });
      expect(list.peers[0]).toMatchObject({
        deviceId: "phone",
        displayName: "Duo",
        role: "client",
        online: false,
      });
      const original = list.peers[1];
      expect(original).toMatchObject({
        deviceId: "server",
        displayName: "Сборка",
      });
      expect(await owner.call("network.names")).toEqual(names);
      for (const invalid of [
        "SERVER",
        "сБОРКА",
        "Д".repeat(49),
        "A\n",
        "abc\u202E",
        4,
        null,
      ])
        await expect(rename("phone", invalid)).rejects.toMatchObject({
          code: "invalid_params",
        });
      await expect(rename("unknown", "Other")).rejects.toMatchObject({
        code: "invalid_params",
      });
      await expect(
        owner.call("network.invite", { deviceId: "duo", role: "node" }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await owner.stop();
      owner = start(desk);
      expect(await owner.call("network.names")).toEqual(names);
      await expect
        .poll(
          async () =>
            (await peer.call("network.list")).peers.find(
              (p: { owner?: boolean }) => p.owner,
            ),
          { timeout: 7500 },
        )
        .toMatchObject({ deviceId: "desk", online: true });
      expect(await remote("network.names")).toEqual(names);
      const change = { deviceId: "server", name: "Other" };
      await expect(peer.call("network.rename", change)).rejects.toMatchObject({
        code: "owner_required",
      });
      await expect(remote("network.rename", change)).rejects.toMatchObject({
        code: "permission_denied",
      });
      const cleared = await rename("desk", "");
      expect(cleared).not.toHaveProperty("displayName");
      expect((await rename("phone", "")).peers[0]).not.toHaveProperty(
        "displayName",
      );
      expect(await remote("network.names")).toEqual({ server: names.server });
      await peer.stop();
      await owner.call("network.revoke", { deviceId: "server" });
      expect(await owner.call("network.names")).toEqual({});
      const next = start();
      try {
        const { id, token } = await owner.call("network.invite", {
          deviceId: "server",
          role: "node",
        });
        const { fingerprint } = await next.call("network.join", { token });
        expect(fingerprint).not.toBe(original.fingerprint);
        await owner.call("network.approve", { id, fingerprint });
        await expect
          .poll(async () => (await next.call("network.list")).configured, {
            timeout: 5000,
          })
          .toBe(true);
        const replacement = (await owner.call("network.list")).peers[1];
        expect(replacement).toMatchObject({ deviceId: "server", fingerprint });
        expect(replacement).not.toHaveProperty("displayName");
        expect(await owner.call("network.names")).toEqual({});
      } finally {
        await next.stop();
      }
    } finally {
      await peer.stop();
      await owner.stop();
      relay.kill();
      await relay.exited;
    }
  },
  25000,
);
