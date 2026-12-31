import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { verifyRelease } from "../../../packages/ui-runtime/src/updates";
import { newProfile, root, start, target } from "./harness";

const id = "test.example";
const viewPermission = `rpc:${id}/version`;
const sourceManifest = {
  id,
  name: "Example",
  entries: { server: "server.ts", view: "ui.tsx", style: "style.css" },
  permissions: ["db.own", "skills.provide"],
  skills: ["skills/release/SKILL.md"],
  schemas: {
    version: {
      type: "object",
      additionalProperties: false,
      properties: { body: { type: "string", maxLength: 100 } },
    },
  },
  viewPermissions: [viewPermission],
  requires: { uiApi: "^1.0.0", slots: [] },
  methods: ["version"],
  migrations: [
    { version: 1, sql: ["CREATE TABLE notes (body TEXT NOT NULL)"] },
  ],
};

// The verifier pins a publisher at compile time. Build a separate binary so
// neither the normal desktop key nor the normal Core binary is touched.
// INF_UNIFIED_TEST=1 bun test ./apps/core/tests/unified.test.ts
// biome-ignore lint/suspicious/noUndeclaredEnvVars: opt in to an isolated Cargo build
test.skipIf(process.env.INF_UNIFIED_TEST !== "1")(
  "one signed package installs, upgrades and rolls back its UI and server together",
  async () => {
    const home = newProfile();
    const build = resolve(
      process.env.BB_THREAD_STORAGE ?? target,
      "unified-test-target",
    );
    const key = join(home, "publisher");
    const catalog = join(home, "releases");
    const source = join(home, "source");
    const artifact = join(catalog, `${id}.json`);
    const profile = join(home, "profile");
    const bundled = join(home, "plugins.json");
    const binary = join(
      build,
      "debug",
      process.platform === "win32" ? "inf-core.exe" : "inf-core",
    );

    function run(...command: string[]) {
      const result = Bun.spawnSync(command, {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: build,
          INF_VIEW_KEY_DIR: key,
          INF_VIEW_CATALOG: catalog,
        },
      });
      if (result.exitCode) throw Error(result.stderr.toString());
    }

    run("bun", "--no-macros", "packages/ui-runtime/publisher.ts");
    const publicKey = (
      await Bun.file(join(key, "publisher.pub")).text()
    ).trim();
    await Bun.write(bundled, "[]");
    await Bun.write(join(source, "style.css"), "@tailwind utilities;");

    async function publish(version: string) {
      await Bun.write(
        join(source, "skills/release/SKILL.md"),
        `---
name: release
description: Read notes for ${version}
method: version
---
Tell the user which release is running using the provided notes.`,
      );
      await Bun.write(
        join(source, "plugin.json"),
        JSON.stringify({ ...sourceManifest, version }),
      );
      await Bun.write(
        join(source, "server.ts"),
        `
        import { definePlugin } from "@inf.codes/plugin-sdk/server";
        export default definePlugin(ctx=>{
          ctx.rpc.handle("version", async ({ body })=>{
            if (typeof body==="string") {
              await ctx.db.run({sql:"INSERT INTO notes(body) VALUES (?)",params:[body]});
            }
            const notes=await ctx.db.all({sql:"SELECT body FROM notes ORDER BY rowid"});
            return {version:"${version}",notes};
          });
        });
      `,
      );
      await Bun.write(
        join(source, "ui.tsx"),
        `
        import { defineView, useCore } from "@inf.codes/ui-runtime";
        import { Button } from "@inf.codes/ui/components/button";
        import { useState } from "react";
        function Example() {
          const { plugin } = useCore();
          const [label, setLabel] = useState("Example ${version}");
          return <Button className="h-10" onClick={async()=>{
            const value=await plugin<{version:string}>("${id}","version",{});
            setLabel(value.version);
          }}>{label}</Button>;
        }
        export default defineView(ui=>ui.slots.add("workbench.tools/v1",Example));
      `,
      );
      run("bun", "run", "plugin:pack", source);
      const { view, server } = (await Bun.file(artifact).json()) as {
        view: string;
        server: string;
      };
      const payload = await verifyRelease(view, publicKey);
      expect(payload.manifest).toMatchObject({
        id,
        version,
        unified: true,
        permissions: [viewPermission],
        serverPermissions: sourceManifest.permissions,
      });
      expect(payload.js).toContain("workbench.tools/v1");
      expect(payload.js).toContain(`Example ${version}`);
      expect(view).not.toContain("INSERT INTO notes");
      expect(view).not.toContain("which release is running");
      expect(JSON.parse(server).manifest).toMatchObject({
        id,
        version,
        permissions: sourceManifest.permissions,
        skills: [
          {
            name: "release",
            description: `Read notes for ${version}`,
            method: "version",
          },
        ],
      });
      expect(JSON.parse(JSON.parse(view).payload).serverDigest).toBe(
        new Bun.CryptoHasher("sha256").update(server).digest("hex"),
      );
      const digest = new Bun.CryptoHasher("sha256").update(view).digest("hex");
      return { view, server, args: { id, version, digest, unified: true } };
    }

    const first = await publish("1.0.0");
    run("cargo", "build", "--locked", "-p", "inf-core");
    const launch = (feed = catalog) =>
      start(profile, bundled, { INF_VIEW_CATALOG: feed }, binary);
    let core = launch();
    const rpc = (params: object = {}) => core.plugin(id, "version", params);
    const listing = async () =>
      (await core.call("views.list")).views.find(
        (row: { id: string }) => row.id === id,
      );
    const installed = async () =>
      (await core.call("plugins.list")).filter(
        (row: { id: string }) => row.id === id,
      );
    async function check(release: typeof first, notes: { body: string }[]) {
      const { version } = release.args;
      expect(await listing()).toMatchObject({
        id,
        unified: true,
        enabled: true,
        installed: version,
      });
      expect(await installed()).toMatchObject([
        {
          id,
          version,
          enabled: true,
          unified: true,
          permissions: sourceManifest.permissions,
          skills: [
            { name: "release", description: `Read notes for ${version}` },
          ],
        },
      ]);
      expect((await installed())[0].skills[0]).not.toHaveProperty("body");
      expect(await rpc()).toEqual({ version, notes });
      const response = await core.call("views.get", {
        id,
        version,
        unified: true,
      });
      expect(response).toEqual({ envelope: release.view });
    }
    try {
      expect(await listing()).toMatchObject({
        id,
        bundled: false,
        enabled: false,
        unified: true,
        serverPermissions: sourceManifest.permissions,
        permissions: [viewPermission],
        version: "1.0.0",
        digest: first.args.digest,
      });
      await expect(rpc()).rejects.toMatchObject({ code: "plugin_not_found" });
      // Older clients cannot silently install a package as a UI-only update.
      await expect(
        core.call("views.install", {
          id,
          version: first.args.version,
          digest: first.args.digest,
        }),
      ).rejects.toMatchObject({ code: "view_invalid" });
      await expect(
        core.call("views.install", {
          id,
          version: first.args.version,
          unified: true,
        }),
      ).rejects.toMatchObject({ code: "view_invalid" });
      await expect(
        core.call("views.install", { ...first.args, digest: "0".repeat(64) }),
      ).rejects.toMatchObject({ code: "view_invalid" });
      expect(await installed()).toHaveLength(0);
      await core.call("views.install", first.args);
      const original = [{ body: "Keep this note" }];
      await rpc(original[0]);
      await check(first, original);

      await core.call("views.enable", { id, enabled: false });
      expect((await installed())[0].skills ?? []).toHaveLength(0);
      await expect(rpc()).rejects.toMatchObject({ code: "plugin_disabled" });
      await core.stop();
      core = launch();
      expect(await listing()).toMatchObject({
        enabled: false,
        installed: "1.0.0",
      });
      await expect(rpc()).rejects.toMatchObject({ code: "plugin_disabled" });
      await core.call("views.enable", { id, enabled: true });
      await check(first, original);
      await core.call("plugins.enable", { id, enabled: false });
      expect(await listing()).toMatchObject({ enabled: false });
      await core.call("plugins.enable", { id, enabled: true });
      expect(await listing()).toMatchObject({ enabled: true });

      const next = await publish("1.1.0");
      expect(await listing()).toMatchObject({
        version: "1.1.0",
        installed: "1.0.0",
      });
      // Both the JS and the skill body are bound to the signed view.
      for (const field of ["source", "skill"]) {
        const changed = JSON.parse(next.server);
        if (field === "source")
          changed.source += "\n/* changed after signing */";
        else changed.manifest.skills[0].body = "Changed after signing";
        await Bun.write(
          artifact,
          JSON.stringify({ view: next.view, server: JSON.stringify(changed) }),
        );
        await expect(
          core.call("views.install", next.args),
        ).rejects.toMatchObject({ code: "view_invalid" });
        await check(first, original);
      }
      await Bun.write(
        artifact,
        JSON.stringify({ view: next.view, server: next.server }),
      );
      await core.call("views.install", next.args);
      await check(next, original);
      const notes = [...original, { body: "Written after upgrade" }];
      await rpc(notes[1]);
      await core.stop();
      // Neither launch below has a catalog. Both releases and the plugin's
      // SQLite data must come from the persisted installation.
      const offline = join(home, "offline");
      core = launch(offline);
      await check(next, notes);
      expect((await listing()).rollback.version).toBe("1.0.0");
      await core.call("views.rollback", {
        id,
        version: "1.0.0",
        unified: true,
      });
      await check(first, notes);
      await core.stop();
      core = launch(offline);
      await check(first, notes);
    } finally {
      await core.stop();
    }
  },
  180000,
);
