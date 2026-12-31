import { definePlugin } from "@inf.codes/plugin-sdk/server";
import { acknowledge, close, send, sync } from "./delivery.ts";
import { worker } from "./expo.ts";
import { configure, key, register, setLevel, status } from "./store.ts";

export default definePlugin((ctx) => {
  const { db, rpc } = ctx;
  rpc.handle("status", (input) => status(db, input));
  rpc.handle("configure", (input) => configure(db, input));
  rpc.handle("level", (input) => setLevel(ctx, input));
  rpc.handle("register", (input) => register(db, input));
  rpc.handle("remove", async (input) => {
    await db.run({
      sql: "DELETE FROM devices WHERE id=?",
      params: [key(input, "id")],
    });
    return { ok: true };
  });
  rpc.handle("sync", (input) => sync(ctx, input));
  rpc.handle("received", async (input) => {
    await acknowledge(db, key(input, "id"));
    return { ok: true };
  });
  rpc.handle("read", async (input) => {
    await close(db, key(input, "id"), Date.now());
    return { ok: true };
  });
  rpc.handle("notifications.send", (input) => send(ctx, input, false));
  rpc.handle("notifications.test", (input) => send(ctx, input, true));
  ctx.jobs.register("deliver", () => worker(ctx));
});
