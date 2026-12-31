import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { newProfile, start } from "./harness";

test("jobs.next shares the Core time zone rules and requires jobs.run without enqueueing", async () => {
  const dir = newProfile();
  const id = "fixture.schedule";
  const restricted = "fixture.restricted";
  await Bun.write(
    join(dir, "plugin.json"),
    JSON.stringify({
      id,
      version: "1.0.0",
      entries: { server: "server.ts" },
      permissions: ["jobs.run"],
      methods: ["preview"],
    }),
  );
  await Bun.write(
    join(dir, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx => ctx.rpc.handle("preview", input => ctx.jobs.next(input)));
  `,
  );
  await buildPlugin(dir);
  const manifest = await Bun.file(join(dir, "dist/plugin.json")).json();
  const source = await Bun.file(join(dir, "dist/server.js")).text();
  const catalog = join(dir, "plugins.json");
  await Bun.write(
    catalog,
    JSON.stringify([
      { manifest, source },
      { manifest: { ...manifest, id: restricted, permissions: [] }, source },
    ]),
  );
  const core = start(newProfile(), catalog);
  try {
    const start = {
      timezone: "Asia/Kathmandu",
      after: Date.parse("2026-01-02T12:15:00.123Z"),
    };
    const recurring = { ...start, cron: "*/15 8-18 * * mon-fri" };
    const once = { ...start, once: "2026-01-02T18:15" };
    const expected = Date.parse("2026-01-02T12:30:00Z");
    for (const input of [once, recurring]) {
      expect(await core.call("jobs.next", input)).toBe(expected);
      expect(await core.plugin(id, "preview", input)).toBe(expected);
      await expect(
        core.plugin(restricted, "preview", input),
      ).rejects.toMatchObject({ code: "permission_denied" });
    }
    for (const bad of [
      start,
      { ...once, ...recurring },
      { ...once, after: expected },
      { ...recurring, timezone: "Mars/Base" },
      { ...recurring, after: 0.25 },
      { ...once, path: "local" },
    ]) {
      await expect(core.plugin(id, "preview", bad)).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
    expect(await core.call("jobs.list")).toEqual({ schedules: [], runs: [] });
  } finally {
    await core.stop();
  }
});
