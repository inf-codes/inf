import { expect, test } from "bun:test";
import { join } from "node:path";
import { presets } from "../../../plugins/theme-assist/palette";
import { newProfile, root, start, target } from "./harness";

type Server = ReturnType<typeof start>;
async function eventually(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return;
    await Bun.sleep(50);
  }
  throw Error("Condition not reached");
}
async function cluster(run: (owner: Server, peer: Server) => Promise<void>) {
  const relay = join(
    target,
    "debug",
    process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
  );
  const proc = Bun.spawn([relay, "serve", "127.0.0.1:0"], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const url = new TextDecoder()
    .decode((await proc.stdout.getReader().read()).value)
    .trim();
  const a = newProfile(),
    b = newProfile();
  const command = Bun.spawnSync([
    relay,
    "provision",
    url,
    `node:desk=${a}`,
    `node:laptop=${b}`,
  ]);
  expect(command.exitCode).toBe(0);
  const owner = start(a),
    peer = start(b);
  try {
    expect((await peer.call("network.list")).relayUrl).toBe(url);
    await eventually(
      async () => (await owner.call("network.list")).peers[0].online,
    );
    expect((await owner.call("network.list")).relayConnected).toBe(true);
    await run(owner, peer);
  } finally {
    await owner.stop();
    await peer.stop();
    proc.kill();
    await proc.exited;
  }
}

test.skipIf(process.platform === "win32")(
  "paired clients share preferences on the selected node and detect conflicting edits",
  async () => {
    await cluster(async (desktop, laptop) => {
      const plugin = "inf.preferences";
      const remote = (method: string, params = {}) =>
        desktop.call("network.call", {
          peer: "laptop",
          method: "plugin.call",
          params: { plugin, method, params },
        });
      const initial = await remote("read");
      const changes = { "inf.codes.theme": "oled" };
      await remote("patch", { changes, expectedRevision: initial.revision });
      const current = await laptop.plugin(plugin, "read");
      expect(current).toEqual({ revision: 1, values: changes });
      expect(await desktop.plugin(plugin, "read")).toEqual(initial);
      const layout = { "inf.workbench.sidebar-width": "auto" };
      await laptop.plugin(plugin, "patch", {
        changes: layout,
        expectedRevision: current.revision,
      });
      await expect(
        remote("patch", {
          changes: { "inf.codes.theme": "light" },
          expectedRevision: current.revision,
        }),
      ).rejects.toMatchObject({ code: "revision_conflict" });
      expect(await remote("read")).toEqual({
        revision: 2,
        values: { ...changes, ...layout },
      });
    });
  },
  25000,
);

test.skipIf(process.platform === "win32")(
  "paired clients share the selected computer's theme library over the relay",
  async () => {
    await cluster(async (a, b) => {
      const onLaptop = (method: string, params = {}) =>
        a.call("network.call", {
          peer: "laptop",
          method: "plugin.call",
          params: { plugin: "inf.themes", method, params },
        });
      const themes = [
        {
          id: "custom-00112233445566778899aabbccddeeff",
          name: "Midnight",
          colors: presets.oled,
        },
      ];
      await onLaptop("replace", { expectedRevision: 0, themes });
      expect(await b.plugin("inf.themes", "list")).toEqual({
        revision: 1,
        themes,
      });
      expect(await a.plugin("inf.themes", "list")).toEqual({
        revision: 0,
        themes: [],
      });
      await b.plugin("inf.themes", "replace", {
        expectedRevision: 1,
        themes: [],
      });
      expect(await onLaptop("list")).toEqual({ revision: 2, themes: [] });
    });
  },
  25000,
);

test.skipIf(process.platform === "win32")(
  "typed CLI addresses a remote plugin and preserves offline snapshots",
  async () => {
    await cluster(async (a, b) => {
      async function cli(...args: string[]) {
        const p = Bun.spawnSync([
          "bun",
          join(root, "apps/cli/index.ts"),
          "--profile",
          a.profile,
          "--node",
          "laptop",
          "plugin",
          ...args,
        ]);
        if (p.exitCode) throw Error(p.stderr.toString());
        return JSON.parse(p.stdout.toString());
      }
      expect(
        await a.call("network.call", {
          peer: "laptop",
          method: "network.ping",
          params: {},
        }),
      ).toEqual({ deviceId: "laptop" });
      for (const method of [
        "binaries.discover",
        "binaries.list",
        "binaries.install",
        "binaries.pick",
        "binaries.bind",
        "binaries.unbind",
        "privacy.open",
      ]) {
        await expect(
          a.call("network.call", { peer: "laptop", method, params: {} }),
        ).rejects.toMatchObject({ code: "permission_denied" });
      }
      const { chat } = await b.open("Remote");
      const help = await cli("inf.tasks", "setPreferences", "--help");
      expect(help.flags).toContain("--expected-revision");
      await cli(
        "inf.tasks",
        "setPreferences",
        "--expected-revision",
        "0",
        "--priority",
        "high",
      );
      const item = await cli(
        "inf.tasks",
        "create",
        "--chat-id",
        chat.id,
        "--title",
        "Remote task",
      );
      expect(item.priority).toBe("high");
      expect((await b.plugin("inf.tasks", "list")).items).toEqual([item]);
      expect((await a.call("state.snapshot")).chats).toEqual([]);
      const [online] = await a.call("network.sync");
      expect(online.snapshot.chats).toEqual([chat]);
      expect(online.error).toBeNull();
      await b.stop();
      await eventually(
        async () => !(await a.call("network.list")).peers[0].online,
      );
      const [offline] = await a.call("network.sync");
      expect(offline.snapshot).toEqual(online.snapshot);
      expect(offline.error).toBe("peer_offline");
      const back = start(b.profile);
      try {
        await back.open("When reconnected");
        await eventually(
          async () => (await a.call("network.list")).peers[0].online,
        );
        expect((await a.call("network.sync"))[0].snapshot.chats).toHaveLength(
          2,
        );
        await a.call("network.revoke", { deviceId: "laptop" });
        expect(await a.call("network.sync")).toEqual([]);
      } finally {
        await back.stop();
      }
    });
  },
  25000,
);

test.skipIf(process.platform === "win32")(
  "secret delivery requires a specific source and replicates rotation and tombstones outside snapshots",
  async () => {
    await cluster(async (a, b) => {
      const ref = { set: "personal", key: "TOKEN" };
      const grant = { ...ref, peer: "desk", enabled: true };
      const share = { ...ref, peer: "laptop" };
      const token = "canary-" + crypto.randomUUID();
      await a.call("secrets.set", { ...ref, value: token });
      await expect(a.call("secrets.share", share)).rejects.toMatchObject({
        code: "permission_denied",
      });
      await expect(
        a.call("network.call", {
          peer: "laptop",
          method: "secrets.grant",
          params: grant,
        }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      await expect(
        a.call("network.call", {
          peer: "laptop",
          method: "secrets.list",
          params: {},
        }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      await b.call("secrets.grant", grant);
      for (const revision of [1, 2, 3]) {
        if (revision === 2)
          await a.call("secrets.set", {
            ...ref,
            value: token + "-2",
            expectedRevision: 1,
          });
        if (revision === 3)
          await a.call("secrets.remove", { ...ref, expectedRevision: 2 });
        const result = await a.call("secrets.share", {
          ...share,
          expectedRevision: revision,
        });
        expect(result).toEqual({ peer: "laptop", revision });
        expect(await a.call("secrets.share", share)).toEqual(result);
        expect(await b.call("secrets.status", ref)).toEqual({
          ...ref,
          revision,
          configured: revision !== 3,
        });
        expect(JSON.stringify(await a.call("network.sync"))).not.toContain(
          token,
        );
        expect(
          JSON.stringify(await b.call("events.list", { after: 0 })),
        ).not.toContain(token);
      }
      await b.call("secrets.grant", { ...grant, enabled: false });
      await expect(a.call("secrets.share", share)).rejects.toMatchObject({
        code: "permission_denied",
      });
    });
  },
  20000,
);

test("a conflicting destination receipt leaves the queued job cancellable on its owner", async () => {
  await cluster(async (a, b) => {
    const params = {
      plugin: "inf.automation",
      job: "report",
      operationId: "already-taken",
      dueAt: Date.now() + 60000,
      params: { label: "pending" },
    };
    const { id } = await a.call("jobs.enqueue", params);
    await b.call("jobs.enqueue", params);
    await expect(
      a.call("jobs.transfer", { id, peer: "laptop", transferId: "conflict" }),
    ).rejects.toMatchObject({ code: "transfer_conflict" });
    expect(
      (await a.call("jobs.cancel", { id, plugin: params.plugin })).status,
    ).toBe("cancelled");
  });
}, 15000);

test("handoff assigns a queued worker to a single destination and repeated confirmation cannot start it twice", async () => {
  await cluster(async (a, b) => {
    const plugin = "inf.automation";
    const params = {
      plugin,
      job: "report",
      operationId: "handoff",
      dueAt: Date.now() + 1400,
      params: { label: "At the destination" },
    };
    const { id } = await a.call("jobs.enqueue", params);
    const move = { id, peer: "laptop", transferId: "op-1" };
    const receipt = await a.call("jobs.transfer", move);
    expect(receipt.status).toBe("transferred");
    expect(await a.call("jobs.transfer", move)).toEqual(receipt);
    await expect(
      a.call("jobs.transfer", { ...move, transferId: "op-2" }),
    ).rejects.toMatchObject({ code: "transfer_conflict" });
    await eventually(async () =>
      (await b.call("jobs.list", { plugin })).runs.some(
        (r: { id: string; status: string }) =>
          r.id === id && r.status === "completed",
      ),
    );
    expect(await a.call("jobs.transfer", move)).toEqual(receipt);
    expect((await a.call("jobs.enqueue", params)).status).toBe("transferred");
    expect(await a.plugin(plugin, "reports")).toEqual([]);
    expect(await b.plugin(plugin, "reports")).toMatchObject([
      { runId: id, label: "At the destination" },
    ]);
  });
}, 20000);
