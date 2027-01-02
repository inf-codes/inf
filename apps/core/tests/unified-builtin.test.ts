import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import { newProfile, productionCatalog, root, start, target } from "./harness";

const id = "inf.inf-control";
const sha = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex");

// Keep the private key in memory. An isolated Core build pins only its public key.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: opt-in isolated Cargo build
test.skipIf(process.env.INF_UNIFIED_TEST !== "1")(
  "one hot update replaces the bundled tool and UI, protects busy workers and recovers a migration",
  async () => {
    const home = newProfile();
    const profile = newProfile();
    const build = join(
      process.env.BB_THREAD_STORAGE ?? target,
      "unified-builtin-target",
    );
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    await Bun.write(
      join(home, "publisher.pub"),
      publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    );
    const compiler = Bun.spawnSync(
      ["cargo", "build", "--locked", "-p", "inf-core"],
      {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: build,
          INF_VIEW_KEY_DIR: home,
        },
      },
    );
    if (compiler.exitCode) throw Error(compiler.stderr.toString());
    const executable = join(
      build,
      "debug",
      process.platform === "win32" ? "inf-core.exe" : "inf-core",
    );
    const builtin = (await Bun.file(productionCatalog).json()).find(
      ({ manifest }: { manifest: { id: string } }) => manifest.id === id,
    );
    const [major, minor, patch] = builtin.manifest.version
      .split(".")
      .map(Number);
    const upgrade = (step: number) => [major, minor, patch + step].join(".");
    const bundled = join(home, "plugins.json");
    await Bun.write(bundled, JSON.stringify([builtin]));
    const feed = join(home, "catalog");
    const update = join(feed, `${id}.json`);
    const query = { id, unified: true };
    const rollback = { ...query, version: null };
    const source = `export default function(method){
    if (!method) return null;
    if (method === "worker.reconcile") {
      const now = Date.now();
      while(Date.now()-now < 750){}
    }
    const value=JSON.parse(__infCall("db.get",JSON.stringify({sql:"SELECT quota FROM policy",params:[]}))).value;
    return {selected:"upgrade",quota:value.quota};
  }`;
    async function publish(
      version: string,
      patch: Record<string, unknown> = {},
      minAppVersion?: string,
    ) {
      const manifest = { ...builtin.manifest, version, ...patch };
      const server = JSON.stringify({
        manifest,
        source: version === builtin.manifest.version ? builtin.source : source,
      });
      const payload = JSON.stringify({
        manifest: {
          id,
          version,
          minAppVersion,
          permissions: [],
          serverPermissions: manifest.permissions,
          unified: true,
          requires: { uiApi: "^1.0.0", slots: [] },
        },
        js: "/* signed test view */",
        css: "",
        serverDigest: sha(server),
      });
      const signature = sign("sha256", Buffer.from(payload), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64");
      const view = JSON.stringify({ payload, signature });
      const archive = JSON.stringify({ view, server });
      await Bun.write(update, archive);
      return {
        archive,
        view,
        request: { ...query, version, digest: sha(view) },
      };
    }
    const launch = () =>
      start(profile, bundled, { INF_OFFICIAL_CATALOG: "off" }, executable);
    let core = launch();
    const listing = async () =>
      (await core.call("views.list")).views.find(
        (view: { id: string }) => view.id === id,
      );
    const server = async () => (await core.call("plugins.list"))[0];
    const overview = () => core.plugin(id, "overview");
    const upgraded = { selected: "upgrade", quota: 4 };
    try {
      const configured = await core.plugin(id, "configure", {
        limit: 4,
        expectedRevision: 0,
      });
      const initial = await overview();
      expect(configured).toBeDefined();
      expect(await listing()).toMatchObject({
        bundled: true,
        enabled: true,
        unified: true,
        serverPermissions: builtin.manifest.permissions,
      });
      // Inf 1.3.0 sends its version only if the selected node reports
      // official status. Local delivery still needs the minimum version.
      const status = (await core.call("state.snapshot")).official;
      expect(status).toMatchObject({
        active: 0,
        localOnly: true,
        refreshIntervalSeconds: 0,
        failed: false,
      });
      expect((await core.call("market.list")).official).toEqual(status);
      const version = builtin.manifest.version;
      const paired = await publish(version, {}, "1.3.0");
      expect(await core.call("market.refresh")).toEqual(status);
      const row = async (clientVersion: string) =>
        (await core.call("views.list", { clientVersion })).views.find(
          (item: { id: string }) => item.id === id,
        );
      expect(await row("1.3.0")).toMatchObject({
        version,
        bundledVersion: version,
        enabled: true,
      });
      expect(await row("1.2.9")).toMatchObject({
        enabled: false,
        blocked: { target: "client", minimum: "1.3.0" },
      });
      expect((await row("1.2.9")).official).toBeUndefined();
      for (const clientVersion of [undefined, "1.2.9"]) {
        await expect(
          core.call("views.get", { ...query, version, clientVersion }),
        ).rejects.toMatchObject({ code: "client_update_required" });
      }
      expect(
        await core.call("views.get", {
          ...query,
          version,
          clientVersion: "1.3.0",
        }),
      ).toEqual({ envelope: paired.view });
      expect(await overview()).toEqual(initial);
      for (const patch of [
        { permissions: [...builtin.manifest.permissions, "files.read"] },
        { tool: { ...builtin.manifest.tool, name: "other" } },
        { jobs: { reconcile: { intervalSeconds: 30 } } },
        { optional: false },
      ]) {
        const invalid = await publish(upgrade(1), patch);
        await expect(
          core.call("views.install", invalid.request),
        ).rejects.toMatchObject({ code: "view_invalid" });
      }
      const first = await publish(upgrade(1));
      const pid = core.proc.pid;
      await core.call("views.install", first.request);
      expect(core.proc.pid).toBe(pid);
      expect(await overview()).toEqual(upgraded);
      expect(await server()).toMatchObject({
        id,
        version: upgrade(1),
        unified: true,
      });
      await expect(
        core.call("views.get", { id, version: upgrade(1) }),
      ).rejects.toMatchObject({ code: "view_invalid" });
      expect(
        await core.call("views.get", { ...query, version: upgrade(1) }),
      ).toEqual({ envelope: first.view });
      await expect(
        core.call("views.rollback", { id, version: null }),
      ).rejects.toMatchObject({ code: "view_invalid" });
      const job = await core.call("jobs.run", { plugin: id, job: "reconcile" });
      async function waitFor(status: string) {
        for (let i = 0; i < 150; i++) {
          const { runs } = await core.call("jobs.list", { plugin: id });
          if (
            runs.find((run: { id: string }) => run.id === job.id)?.status ===
            status
          )
            return;
          await Bun.sleep(20);
        }
        throw Error(`Worker did not reach ${status}`);
      }
      await waitFor("running");
      await expect(core.call("views.rollback", rollback)).rejects.toMatchObject(
        { code: "plugin_busy" },
      );
      await expect(
        core.call("plugins.enable", { id, enabled: false }),
      ).rejects.toMatchObject({ code: "plugin_busy" });
      await waitFor("completed");
      await core.call("views.rollback", rollback);
      expect(await overview()).toEqual(initial);
      const nextMigration = builtin.manifest.migrations.length + 1;
      const broken = await publish(upgrade(2), {
        migrations: [
          ...builtin.manifest.migrations,
          {
            version: nextMigration,
            sql: ["UPDATE policy SET quota=0", "INSERT INTO missing VALUES(1)"],
          },
        ],
      });
      await expect(
        core.call("views.install", broken.request),
      ).rejects.toMatchObject({ code: "db_error" });
      expect(await overview()).toEqual(initial);
      const next = await publish(upgrade(3), {
        migrations: [
          ...builtin.manifest.migrations,
          {
            version: nextMigration,
            sql: ["CREATE TABLE extra(id INTEGER PRIMARY KEY)"],
          },
        ],
      });
      await core.call("views.install", next.request);
      expect(await overview()).toEqual(upgraded);
      expect((await listing()).rollback).toBeUndefined();
      await expect(core.call("views.rollback", rollback)).rejects.toMatchObject(
        { code: "view_invalid" },
      );
      await core.stop();
      // Simulate process loss after the second database migrated but before the
      // main transaction committed. Only the signed pending bytes can recover it.
      const db = new Database(join(profile, "core.sqlite"), {
        readwrite: true,
        create: false,
      });
      try {
        db.query(
          "UPDATE view_packages SET pending=active,active=NULL WHERE id=?",
        ).run(id);
      } finally {
        db.close();
      }
      await Bun.write(update, "{}");
      core = launch();
      expect((await listing()).installed).toBe(upgrade(3));
      expect(await overview()).toEqual(upgraded);
      await core.call("views.enable", { id, enabled: false });
      expect((await server()).enabled).toBe(false);
      await core.stop();
      core = launch();
      expect((await listing()).enabled).toBe(false);
      await core.call("plugins.enable", { id, enabled: true });
      expect(await overview()).toEqual(upgraded);
    } finally {
      await core.stop();
    }
  },
  180000,
);
