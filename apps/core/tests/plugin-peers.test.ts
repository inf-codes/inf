import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer } from "../../../packages/plugin-sdk/build";
import { cluster } from "./cluster";
import { catalog, newProfile } from "./harness";

test.skipIf(process.platform === "win32")(
  "server peers require the same plugin, grants, an authenticated node and its pinned fingerprint",
  async () => {
    const folder = newProfile();
    const id = "fixture.peer";
    const other = "fixture.other";
    const file = join(folder, "catalog.json");
    const entries = await Bun.file(catalog).json();
    await Bun.write(
      join(folder, "server.ts"),
      `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>{
      ctx.rpc.handle("list",()=>ctx.peers.list());
      ctx.rpc.handle("ask",input=>ctx.peers.call(input));
      ctx.rpc.handle("nest",()=>ctx.rpc.call({plugin:"fixture.peer",method:"list",params:{}}));
      ctx.peers.register(async({peer,params})=>{
        const error=async f=>{try{await f();return "allowed"}catch(e){return e.code}};
        return {
          sender:peer.deviceId, received:params,
          forward:await error(()=>ctx.peers.call({deviceId:peer.deviceId,fingerprint:peer.fingerprint,params:{}})),
          fullAccess:await error(()=>ctx.turns.start({permission:"full"})),
        };
      });
    });
  `,
    );
    const base = { version: "1.0.0", entries: { server: "server.ts" } };
    entries.push(
      await buildServer(folder, {
        ...base,
        id,
        permissions: [
          "peers.read",
          "peers.call",
          "peers.receive",
          "turns.write",
        ],
        methods: ["list", "ask", "peer.handle"],
      }),
    );
    entries.push(
      await buildServer(folder, {
        ...base,
        id: other,
        permissions: ["rpc:" + id + "/list"],
        methods: ["list", "ask", "nest"],
      }),
    );
    await Bun.write(file, JSON.stringify(entries));
    await cluster(async (desk, mac) => {
      const denied = { code: "permission_denied" };
      const [target] = await desk.plugin(id, "list");
      const payload = {
        deviceId: "laptop",
        fingerprint: target.fingerprint,
        params: { peer: { deviceId: "fake" }, method: "list" },
      };
      await expect(desk.plugin(other, "list")).rejects.toMatchObject(denied);
      await expect(desk.plugin(other, "nest")).rejects.toMatchObject(denied);
      await expect(desk.plugin(other, "ask", payload)).rejects.toMatchObject(
        denied,
      );
      await expect(
        mac.plugin(id, "peer.handle", { peer: target, params: {} }),
      ).rejects.toMatchObject(denied);
      await expect(
        desk.call("network.call", {
          peer: "laptop",
          method: "internal.plugin.call",
          params: { plugin: id, params: {} },
        }),
      ).rejects.toMatchObject(denied);
      await expect(
        desk.plugin(id, "ask", { ...payload, fingerprint: "stale" }),
      ).rejects.toMatchObject({ code: "untrusted_device" });
      expect(
        await desk.plugin(id, "ask", { ...payload, plugin: other }),
      ).toEqual({
        sender: "desk",
        received: payload.params,
        forward: "permission_denied",
        fullAccess: "permission_denied",
      });
      const plugins = await mac.call("plugins.list");
      expect(
        plugins.find((p: { id: string }) => p.id === id).methods,
      ).not.toContain("peer.handle");
    }, file);
  },
  20000,
);
