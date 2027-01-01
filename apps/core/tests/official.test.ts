import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { sign } from "node:crypto";
import { join } from "node:path";
import { version as clientVersion } from "../../../package.json";
import { newProfile, productionCatalog, root, start, target } from "./harness";

// biome-ignore lint/suspicious/noUndeclaredEnvVars: opt-in isolated Cargo build
test.skipIf(process.env.INF_OFFICIAL_TEST !== "1")(
  "official releases deliver new code, enforce policy and survive offline restart",
  async () => {
    const home = newProfile();
    const profile = newProfile();
    const build = join(
      process.env.BB_THREAD_STORAGE ?? target,
      "official-target",
    );
    const env = {
      ...process.env,
      CARGO_TARGET_DIR: build,
      INF_VIEW_KEY_DIR: home,
      INF_OFFICIAL_CATALOG: join(home, "feed"),
    };
    function run(...cmd: string[]) {
      const result = Bun.spawnSync(cmd, { env, cwd: root });
      if (result.exitCode) throw Error(result.stderr.toString());
    }
    run("bun", "run", "views:keygen");
    run("cargo", "build", "--locked", "-p", "inf-core");
    run("bun", "run", "plugins:pack", "1", env.INF_OFFICIAL_CATALOG);
    const binary = join(
      build,
      "debug",
      process.platform === "win32" ? "inf-core.exe" : "inf-core",
    );
    const open = (dir = env.INF_OFFICIAL_CATALOG) =>
      start(
        profile,
        productionCatalog,
        { ...env, INF_OFFICIAL_CATALOG: dir },
        binary,
      );
    const pointer = join(env.INF_OFFICIAL_CATALOG, "index.json");
    const initial = await Bun.file(pointer).text();
    const index = JSON.parse(JSON.parse(initial).payload);
    const catalog = await Bun.file(
      join(env.INF_OFFICIAL_CATALOG, `${index.sha256}.json`),
    ).json();
    const key = await Bun.file(join(home, "publisher.pem")).text();
    const signed = (value: unknown) => {
      const payload = JSON.stringify(value);
      const signature = sign("sha256", Buffer.from(payload), {
        key,
        dsaEncoding: "ieee-p1363",
      }).toString("base64");
      return JSON.stringify({ payload, signature });
    };
    const publish = async (
      revision: number,
      contents: unknown,
      corrupt = false,
    ) => {
      const body = JSON.stringify(contents);
      const sha256 = new Bun.CryptoHasher("sha256").update(body).digest("hex");
      await Bun.write(
        join(env.INF_OFFICIAL_CATALOG, `${sha256}.json`),
        corrupt ? body.replace("inf.", "bad.") : body,
      );
      await Bun.write(
        pointer,
        signed({ ...index, revision, sha256, size: Buffer.byteLength(body) }),
      );
    };
    let core = open();
    const rejected = async () => {
      await expect(core.call("market.refresh")).rejects.toMatchObject({
        code: "official_invalid",
      });
    };
    try {
      await expect(
        core.call("market.refresh", { url: "https://example.org" }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await Bun.write(pointer, initial.replace("plugins.v1", "plugins.v2"));
      await rejected();
      await Bun.write(pointer, initial);
      expect(await core.call("market.refresh")).toMatchObject({
        active: 1,
        pending: null,
      });
      await core.stop();
      core = open();
      expect((await core.call("market.list")).official).toMatchObject({
        active: 1,
        pending: null,
      });
      type Row = {
        id: string;
        official?: boolean;
        version: string;
        unified?: boolean;
        enabled: boolean;
        required: boolean;
      };
      const views = async (): Promise<Row[]> =>
        (await core.call("views.list", { clientVersion })).views;
      const supported = await core.call("views.list", {
        clientVersion: "1.3.0",
      });
      expect(
        supported.views.find((r: Row) => r.id === "inf.settings"),
      ).toMatchObject({
        official: true,
      });
      const legacy = await core.call("views.list", { clientVersion: "1.2.9" });
      expect(
        legacy.views.find((r: Row) => r.id === "inf.settings"),
      ).toMatchObject({
        blocked: { target: "client", minimum: "1.3.0" },
      });
      const servers: Row[] = await core.call("plugins.list");
      const ui = (await views()).filter((r) => r.official);
      expect(ui.length).toBe(catalog.views.length);
      expect(servers.every((r) => r.official)).toBe(true);
      expect(servers.filter((r) => !r.unified).length).toBe(
        catalog.servers.length,
      );
      for (const { id, version, unified, required } of ui) {
        const response = await core.call("views.get", {
          id,
          version,
          unified,
          clientVersion,
        });
        expect(Object.keys(response)).toEqual(["envelope"]);
        if (required)
          await expect(
            core.call("views.enable", { id, enabled: false }),
          ).rejects.toMatchObject({ code: "plugin_required" });
      }
      for (const { id, required } of servers) {
        if (required)
          await expect(
            core.call("plugins.enable", { id, enabled: false }),
          ).rejects.toMatchObject({ code: "plugin_required" });
      }
      await core.call("views.enable", { id: "inf.settings", enabled: false });
      await core.call("plugins.enable", { id: "inf.git", enabled: false });
      const serverId = "inf.remote-test";
      const viewId = "inf.remote-page";
      const notes = catalog.servers.find(
        ({ manifest }: { manifest: { id: string } }) =>
          manifest.id === "inf.notes",
      );
      notes.manifest.version = "9999.0.0";
      notes.source = 'export default () => "updated notes"';
      catalog.servers.push({
        manifest: {
          id: serverId,
          version: "1.0.0",
          permissions: [],
          methods: ["read"],
          optional: true,
          entries: { server: "server.js" },
        },
        source: 'export default () => "from remote"',
      });
      catalog.views.push(
        signed({
          manifest: {
            id: viewId,
            version: "1.0.0",
            permissions: [],
            requires: { uiApi: "^1.0.0", slots: [] },
          },
          js: "/* signed example */",
          css: "",
        }),
      );
      catalog.required.push(viewId);
      const combined = "inf.remote-pair";
      const combinedRelease = (v: string) => {
        const server = JSON.stringify({
          manifest: {
            id: combined,
            version: v,
            permissions: ["jobs.run"],
            jobs: { test: {} },
            methods: ["read", "worker.test"],
            optional: true,
            entries: { server: "server.js" },
          },
          source: `export default method=>{if(method==="worker.test"){const stop=Date.now()+1800;while(Date.now()<stop){}}return "${v}"}`,
        });
        return JSON.stringify({
          server,
          view: signed({
            manifest: {
              id: combined,
              version: v,
              unified: true,
              permissions: [],
              serverPermissions: ["jobs.run"],
              requires: { uiApi: "^1.0.0", slots: [] },
            },
            serverDigest: new Bun.CryptoHasher("sha256")
              .update(server)
              .digest("hex"),
            js: "/* paired UI */",
            css: "",
          }),
        });
      };
      const pairIndex = catalog.views.push(combinedRelease("1.0.0")) - 1;
      await publish(2, catalog, true);
      await rejected();
      await publish(2, { ...catalog, servers: [] });
      await rejected();
      await publish(2, {
        ...catalog,
        servers: [
          ...catalog.servers,
          {
            ...notes,
            manifest: { ...notes.manifest, id: "inf.untrusted", binaries: {} },
          },
        ],
      });
      await rejected();
      await publish(2, catalog);
      expect(await core.call("market.refresh")).toMatchObject({
        active: 2,
        pending: null,
      });
      expect((await views()).some((r) => r.id === viewId)).toBe(true);
      expect(await core.plugin(serverId, "read")).toBe("from remote");
      expect(await core.plugin("inf.notes", "list")).toBe("updated notes");
      await Bun.write(pointer, initial);
      await rejected();
      const currentVersion = (await core.call("state.snapshot")).viewsRevision;
      const pid = core.proc.pid;
      expect(await core.plugin(combined, "read")).toBe("1.0.0");
      catalog.views[pairIndex] = combinedRelease("2.0.0");
      const unavailable = "inf.later";
      catalog.views.push(
        signed({
          manifest: {
            id: unavailable,
            description: "A newer interface",
            author: "inf.codes",
            version: "1.0.0",
            minAppVersion: "99.0.0",
            requires: { uiApi: "^1.0.0", slots: [] },
            permissions: [],
          },
          js: "/* requires newer client */",
          css: "",
        }),
      );
      const updated = catalog.servers.at(-1);
      updated.manifest.version = "2.0.0";
      updated.source = "export default (";
      await publish(3, catalog);
      await rejected();
      expect(await core.plugin(serverId, "read")).toBe("from remote");
      updated.source = 'export default () => "updated while busy"';
      notes.manifest.version = "10000.0.0";
      notes.source = 'export default () => "too new"';
      catalog.minimum = { "inf.notes": "99.0.0" };
      await publish(3, catalog);
      const job = await core.call("jobs.run", {
        plugin: combined,
        job: "test",
      });
      for (let n = 0; n < 100; n++) {
        const { runs } = await core.call("jobs.list", { plugin: combined });
        if (
          runs.some(
            (r: { id: string; status: string }) =>
              r.id === job.id && r.status === "running",
          )
        )
          break;
        await Bun.sleep(20);
      }
      expect(await core.call("market.refresh")).toMatchObject({
        active: 3,
        pending: 3,
        waiting: [combined],
        blocked: [{ id: "inf.notes", target: "computer", minimum: "99.0.0" }],
      });
      expect(await core.plugin(serverId, "read")).toBe("updated while busy");
      expect(await core.plugin("inf.notes", "list")).toBe("updated notes");
      expect((await views()).find((r) => r.id === combined)?.version).toBe(
        "1.0.0",
      );
      const request = { id: unavailable, version: "1.0.0" };
      const listing = await core.call("views.list", { clientVersion: "1.2.0" });
      expect(
        listing.views.find((r: Row) => r.id === unavailable),
      ).toMatchObject({
        blocked: {
          minimum: "99.0.0",
          target: "client",
          current: "1.2.0",
          description: "A newer interface",
          author: "inf.codes",
        },
      });
      await expect(
        core.call("views.get", { ...request, clientVersion: "1.2.0" }),
      ).rejects.toMatchObject({ code: "client_update_required" });
      expect(
        (await core.call("views.get", { ...request, clientVersion: "99.0.0" }))
          .envelope,
      ).toBeString();
      await Bun.write(pointer, initial);
      for (let n = 0; n < 120; n++) {
        if (!(await core.call("market.list")).official.pending) break;
        await Bun.sleep(50);
      }
      expect((await core.call("market.list")).official.pending).toBeNull();
      expect((await views()).find((r) => r.id === combined)?.version).toBe(
        "2.0.0",
      );
      expect(await core.plugin(combined, "read")).toBe("2.0.0");
      expect((await core.call("state.snapshot")).viewsRevision).toBeGreaterThan(
        currentVersion,
      );
      expect(core.proc.pid).toBe(pid);
      await core.stop();
      core = open(join(home, "offline"));
      await rejected();
      expect(await core.plugin(serverId, "read")).toBe("updated while busy");
      expect(await core.plugin("inf.notes", "list")).toBe("updated notes");
      const rows = await views();
      expect(rows.find((r) => r.id === viewId)).toMatchObject({
        required: true,
        enabled: true,
        official: true,
      });
      for (const id of ["inf.git", "inf.settings"])
        expect(rows.find((r) => r.id === id)?.enabled).toBe(false);
      await expect(
        core.call("views.enable", { id: viewId, enabled: false }),
      ).rejects.toMatchObject({ code: "plugin_required" });
      await core.stop();
      const db = new Database(join(profile, "official.sqlite"));
      db.run("UPDATE releases SET body='invalid' WHERE revision=3");
      db.close();
      core = open(join(home, "offline"));
      expect((await core.call("market.list")).official.active).toBe(2);
    } finally {
      await core.stop();
    }
  },
  600000,
);
