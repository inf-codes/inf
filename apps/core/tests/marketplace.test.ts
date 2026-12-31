import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyRelease } from "../../../packages/ui-runtime/src/updates";
import { encode, generate } from "../../../plugins-marketplace/catalog";
import { artifact, type Plugin } from "../../../plugins-marketplace/model";
import { publicKey, signBytes } from "../../../plugins-marketplace/review";
import { viewFixture } from "../../../plugins-marketplace/tests/view-fixture";
import { newProfile, start } from "./harness";

type Instance = ReturnType<typeof start>;
const active = new Set<Instance>();
async function stop(core: Instance) {
  await core.stop();
  active.delete(core);
}
afterEach(async () => {
  for (const core of active) await stop(core);
});

const id = "alice.notebook";
const publisher = "alice";
const repository = "https://github.com/alice/notebook";
const error = (code: string) => expect.objectContaining({ code });

function mirror() {
  const profile = newProfile();
  const directory = join(profile, "marketplace");
  const artifacts = join(directory, "artifacts");
  mkdirSync(artifacts, { recursive: true, mode: 0o700 });
  const signingKey = generateKeyPairSync("ed25519")
    .privateKey.export({ format: "pem", type: "pkcs8" })
    .toString();
  writeFileSync(
    join(directory, "trust.json"),
    encode({ publicKey: publicKey(signingKey) }),
    { mode: 0o600 },
  );
  const index = join(directory, "marketplace.json");
  const signature = index + ".sig";
  const empty = join(profile, "local.json");
  writeFileSync(empty, "[]");
  function launch(builtins = false) {
    const core = start(profile, builtins ? undefined : empty);
    active.add(core);
    return core;
  }
  function publish(
    revision: number,
    version: string,
    options: {
      failedMigration?: boolean;
      permission?: string;
      change?: (entry: Plugin) => void;
      source?: string;
      views?: Plugin[];
    } = {},
  ) {
    const migrations = [
      { version: 1, sql: ["CREATE TABLE notes (body TEXT NOT NULL)"] },
    ];
    if (version !== "1.0.0")
      migrations.push({
        version: 2,
        sql: [
          "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
          ...(options.failedMigration
            ? [
                "UPDATE notes SET body='incorrect'",
                "INSERT INTO missing VALUES (1)",
              ]
            : []),
        ],
      });
    const permissions = [
      "db.own",
      ...(options.permission ? [options.permission] : []),
    ];
    const meta = encode({
      id,
      version,
      entries: { server: "server.js" },
      permissions,
      methods: ["add", "list"],
      migrations,
    });
    const source = Buffer.from(
      options.source ??
        `export default function(method,params){
     function sql(name,query){
       const reply=JSON.parse(__infCall(name,JSON.stringify(query)));
       if(!reply.ok)throw Error(reply.error.message);
       return reply.value;
     }
     if(method==="add") sql("db.run",{sql:"INSERT INTO notes(body) VALUES (?)",params:[params.body]});
     return {version:${JSON.stringify(version)},notes:sql("db.all",{sql:"SELECT * FROM notes ORDER BY rowid"})};
   }`,
    );
    const commit = revision.toString(16).padStart(40, "0");
    const prefix = `https://raw.githubusercontent.com/alice/notebook/${commit}/dist`;
    const manifest = artifact("manifest", prefix + "/plugin.json", meta);
    const server = artifact("server", prefix + "/server.js", source);
    const entry: Plugin = {
      id,
      version,
      publisher,
      repository,
      commit,
      name: "Synthetic notebook",
      description: "A local test fixture.",
      permissions,
      kind: "server",
      source: "community",
      artifacts: [manifest, server],
    };
    const manifestPath = join(artifacts, manifest.sha256);
    const serverPath = join(artifacts, server.sha256);
    writeFileSync(manifestPath, meta);
    writeFileSync(serverPath, source);
    options.change?.(entry);
    const data = encode({
      schemaVersion: 1,
      revision,
      plugins: [entry, ...(options.views ?? [])],
    });
    writeFileSync(index, data);
    writeFileSync(signature, signBytes(data, signingKey) + "\n");
    const args = { id, version, revision };
    return {
      args,
      source,
      meta,
      serverPath,
      manifestPath,
      install: (core: Instance) => core.call("market.install", args),
    };
  }
  return { profile, launch, publish, index, signature, artifacts };
}

test("market.views preserves signed bytes and the client independently verifies the publisher", async () => {
  const fixture = viewFixture();
  const { plugins } = generate(fixture.base);
  const market = mirror();
  const release = plugins[0].artifacts.find((part) => part.kind === "view");
  if (!release) throw Error("Missing UI envelope");
  const file = join(market.artifacts, release.sha256);
  writeFileSync(file, fixture.envelope);
  market.publish(1, "1.0.0", { views: plugins });
  const core = market.launch();
  const envelopes = await core.call("market.views");
  expect(envelopes).toEqual([fixture.envelope]);
  expect((await verifyRelease(envelopes[0], fixture.pub)).manifest.id).toBe(
    fixture.id,
  );
  await expect(verifyRelease(envelopes[0], viewFixture().pub)).rejects.toThrow(
    "signature",
  );
  writeFileSync(file, fixture.envelope.replace("chats.read", "files.read"));
  await expect(core.call("market.views")).rejects.toEqual(
    error("market_invalid"),
  );
});

test("signed install, disable, restart, re-enable and upgrade retain database contents", async () => {
  const market = mirror();
  const first = market.publish(1, "1.0.0");
  let core = market.launch();
  expect(await core.call("market.list")).toMatchObject({
    configured: true,
    revision: 1,
    plugins: [{ id, installed: null, enabled: false }],
  });
  await expect(core.plugin(id, "list")).rejects.toEqual(
    error("plugin_not_found"),
  );
  expect(await first.install(core)).toMatchObject({ id, version: "1.0.0" });
  const saved = { version: "1.0.0", notes: [{ body: "Привет" }] };
  expect(await core.plugin(id, "add", { body: "Привет" })).toEqual(saved);
  await core.call("market.enable", { id, enabled: false });
  await expect(core.plugin(id, "list")).rejects.toEqual(
    error("plugin_not_found"),
  );
  await stop(core);
  core = market.launch();
  expect((await core.call("market.list")).plugins[0]).toMatchObject({
    installed: "1.0.0",
    enabled: false,
  });
  await expect(core.plugin(id, "list")).rejects.toEqual(
    error("plugin_not_found"),
  );
  await core.call("market.enable", { id, enabled: true });
  expect(await core.plugin(id, "list")).toEqual(saved);
  const pid = core.proc.pid;
  const second = market.publish(2, "1.1.0");
  await second.install(core);
  const updated = { version: "1.1.0", notes: [{ body: "Привет", pinned: 0 }] };
  expect(core.proc.pid).toBe(pid);
  expect(await core.plugin(id, "list")).toEqual(updated);
  await expect(second.install(core)).rejects.toEqual(error("market_invalid"));
  await stop(core);
  // Restoring an installation uses the verified, stored release, never current mirror bytes.
  writeFileSync(second.serverPath, "tampered");
  writeFileSync(market.signature, "invalid");
  core = market.launch();
  expect(await core.plugin(id, "list")).toEqual(updated);
  await expect(core.call("market.list")).rejects.toEqual(
    error("market_invalid"),
  );
});

test("reject altered index, artifact bytes, review races and rollback of index or version", async () => {
  const market = mirror();
  const initial = market.publish(8, "1.1.0");
  const core = market.launch();
  await initial.install(core);
  market.publish(7, "1.2.0");
  await expect(core.call("market.list")).rejects.toEqual(
    error("market_invalid"),
  );
  market.publish(8, "1.2.0");
  await expect(core.call("market.list")).rejects.toEqual(
    error("market_invalid"),
  );
  const old = market.publish(9, "1.0.0");
  await expect(old.install(core)).rejects.toEqual(error("market_invalid"));
  const current = market.publish(10, "1.2.0");
  await expect(
    core.call("market.install", { ...current.args, revision: 9 }),
  ).rejects.toEqual(error("market_invalid"));
  await expect(
    core.call("market.install", { ...current.args, version: "1.3.0" }),
  ).rejects.toEqual(error("market_invalid"));
  const tampered = Buffer.from(current.source);
  tampered[0] ^= 1;
  writeFileSync(current.serverPath, tampered);
  await expect(current.install(core)).rejects.toEqual(error("market_invalid"));
  writeFileSync(current.serverPath, current.source);
  writeFileSync(
    current.manifestPath,
    Buffer.from(current.meta.toString().replace("alice.", "other.")),
  );
  await expect(current.install(core)).rejects.toEqual(error("market_invalid"));
  writeFileSync(market.index, "{}");
  await expect(current.install(core)).rejects.toEqual(error("market_invalid"));
  const confused = market.publish(11, "1.2.0", {
    change(entry) {
      entry.permissions = [];
    },
  });
  await expect(confused.install(core)).rejects.toEqual(error("market_invalid"));
  const privileged = market.publish(12, "1.2.0", { permission: "files.read" });
  await expect(privileged.install(core)).rejects.toEqual(
    error("permission_denied"),
  );
  const badStartup = market.publish(13, "1.2.0", {
    source: 'throw Error("broken module"); export default () => null;',
  });
  await expect(badStartup.install(core)).rejects.toEqual(
    error("market_invalid"),
  );
  expect(await core.plugin(id, "list")).toEqual({
    version: "1.1.0",
    notes: [],
  });
});

test("failed migration rolls back schema, rows and code before a corrected release", async () => {
  const market = mirror();
  let core = market.launch();
  await market.publish(1, "1.0.0").install(core);
  const before = await core.plugin(id, "add", { body: "Preserved" });
  const broken = market.publish(2, "1.1.0", { failedMigration: true });
  await expect(broken.install(core)).rejects.toEqual(error("db_error"));
  expect(await core.plugin(id, "list")).toEqual(before);
  expect((await core.call("market.list")).plugins[0]).toMatchObject({
    installed: "1.0.0",
    enabled: true,
  });
  await stop(core);
  core = market.launch();
  expect(await core.plugin(id, "list")).toEqual(before);
  await market.publish(3, "1.1.1").install(core);
  expect(await core.plugin(id, "list")).toEqual({
    version: "1.1.1",
    notes: [{ body: "Preserved", pinned: 0 }],
  });
});

test("tampered active bytes fail closed when restoring the signed installation", async () => {
  const market = mirror();
  const core = market.launch();
  await market.publish(1, "1.0.0").install(core);
  await stop(core);
  const db = new Database(join(market.profile, "core.sqlite"), {
    readwrite: true,
    create: false,
  });
  try {
    db.query(
      "UPDATE market_packages SET active=json_set(active,'$.source',?) WHERE id=?",
    ).run('export default () => "unexpected";', id);
  } finally {
    db.close();
  }
  const reopened = market.launch();
  await expect(reopened.plugin(id, "list")).rejects.toEqual(
    error("plugin_not_found"),
  );
  await expect(
    reopened.call("market.enable", { id, enabled: true }),
  ).rejects.toEqual(error("market_invalid"));
});

// biome-ignore lint/suspicious/noUndeclaredEnvVars: this is an opt-in standalone browser test
test.skipIf(process.env.INF_MARKET_BROWSER !== "1")(
  "Plugin details install, update and disable a signed fixture",
  async () => {
    const { desktopHarness } = await import(
      "../../../packages/ui-runtime/tests/browser"
    );
    const { home, browser, connect, errors } = await desktopHarness();
    const market = mirror();
    market.publish(1, "1.0.0");
    const core = market.launch(true);
    try {
      const path = join(home, "synthetic");
      expect(
        Bun.spawnSync(["/usr/bin/git", "init", "--quiet", "--template=", path])
          .exitCode,
      ).toBe(0);
      await core.plugin("inf.projects", "open", { path });
      const page = browser.pages()[0];
      await connect(page, core.call);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button("Plugins").click();
      const details = button("Details for Synthetic notebook");
      await details.click();
      const entry = page.getByRole("main", { name: "Synthetic notebook" });
      const action = (name: string) =>
        entry.getByRole("button", { name, exact: true });
      const toggle = (name: string) =>
        entry.getByRole("switch", { name: name + " " + id, exact: true });
      await entry.getByText("db.own", { exact: true }).waitFor();
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, "marketplace-review.png"),
          animations: "disabled",
        });
      await action("Install").click();
      await toggle("Disable").waitFor();
      expect((await core.plugin(id, "list")).version).toBe("1.0.0");
      market.publish(2, "1.1.0");
      await button("Back to plugins").click();
      await button("Check for updates").click();
      await details.click();
      await action("Update").click();
      await entry.getByText(/1\.1\.0/).waitFor();
      await toggle("Disable").click();
      await toggle("Enable").waitFor();
      await expect(core.plugin(id, "list")).rejects.toEqual(
        error("plugin_not_found"),
      );
      await toggle("Enable").click();
      await toggle("Disable").waitFor();
      expect((await core.plugin(id, "list")).version).toBe("1.1.0");
      expect(errors).toEqual([]);
      if (process.env.INF_UI_EVIDENCE)
        console.log(
          "Marketplace review screenshot",
          join(home, "marketplace-review.png"),
        );
    } finally {
      await browser.close();
    }
  },
  30000,
);
