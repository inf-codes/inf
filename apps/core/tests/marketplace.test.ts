import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "../../mobile/bridge";
import { newProfile, productionCatalog, root, start, target } from "./harness";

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

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

function artifact(kind: string, url: string, bytes: Buffer) {
  return {
    kind,
    url,
    bytes: bytes.byteLength,
    sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  };
}

// A separately configured package mirror can still restore existing installs.
// The public repository directory contains no executable package metadata.
function mirror() {
  const profile = newProfile();
  const directory = join(profile, "marketplace");
  const artifacts = join(directory, "artifacts");
  mkdirSync(artifacts, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { x } = publicKey.export({ format: "jwk" });
  if (!x) throw Error("Missing test public key");
  writeFileSync(
    join(directory, "trust.json"),
    encode({ publicKey: Buffer.from(x, "base64url").toString("base64") }),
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
      change?: (entry: { permissions: string[] }) => void;
      source?: string;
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
    const entry = {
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
      plugins: [entry],
    });
    writeFileSync(index, data);
    writeFileSync(signature, sign(null, data, privateKey).toString("base64"));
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
  return { profile, launch, publish, index, signature };
}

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

test("reject altered index, artifact bytes, revision races and rollback of index or version", async () => {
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
  expect((await core.call("market.list")).plugins[0].rollback).toBeNull();
  await expect(
    core.call("market.rollback", { id, version: "1.0.0" }),
  ).rejects.toEqual(error("market_invalid"));
  expect(await core.plugin(id, "list")).toEqual({
    version: "1.1.1",
    notes: [{ body: "Preserved", pinned: 0 }],
  });
});

test("a node without signed UI resources retains builtins and blocks plugin administration from JS workers", async () => {
  const market = mirror();
  const core = market.launch();
  const { views, revision } = await core.call("views.list");
  expect(revision).toBeGreaterThan(0);
  expect(views.some((entry: { version?: string }) => entry.version)).toBe(
    false,
  );
  expect(views).toContainEqual(
    expect.objectContaining({
      id: "inf.workbench",
      required: true,
      bundled: true,
    }),
  );
  // An older phone still has the former task shortcut bundled. Absence alone
  // would keep it mounted, even with no signed release on the computer.
  expect(views).toContainEqual({
    id: "inf.task-button",
    enabled: false,
    required: false,
    bundled: false,
  });
  await expect(
    core.call("views.enable", { id: "inf.task-button", enabled: true }),
  ).rejects.toMatchObject({ code: "view_invalid" });
  const methods = [
    "market.list",
    "market.install",
    "market.enable",
    "market.rollback",
    "views.enable",
    "views.get",
    "views.install",
    "views.rollback",
    "plugins.enable",
  ];
  const release = market.publish(1, "1.0.0", {
    source: `export default function(method) {
      if (!method) return null;
      return ${JSON.stringify(methods)}.map(op => JSON.parse(__infCall(op,'{"id":"inf.chat-assist","enabled":false}')).error.code);
    }`,
  });
  await release.install(core);
  expect(await core.plugin(id, "list")).toEqual(
    methods.map(() => "permission_denied"),
  );
  expect(await core.call("views.list")).toEqual({ views, revision });
});

test("a paired phone can manage a node's releases through the native relay", async () => {
  const market = mirror();
  const first = market.publish(1, "1.1.0");
  const profile = newProfile();
  const relay = join(
    target,
    "debug",
    process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
  );
  const server = Bun.spawn([relay, "serve", "127.0.0.1:0"], { stdout: "pipe" });
  try {
    const url = new TextDecoder()
      .decode((await server.stdout.getReader().read()).value)
      .trim();
    expect(
      Bun.spawnSync([
        relay,
        "provision",
        url,
        `node:desk=${market.profile}`,
        `client:phone=${profile}`,
      ]).exitCode,
    ).toBe(0);
    const core = start(market.profile, productionCatalog);
    active.add(core);
    const phone = Bun.spawn(
      [
        "bun",
        join(root, "packages/ui-runtime/tests/mobile-native.ts"),
        profile,
      ],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    try {
      const reader = phone.stdout
        .pipeThrough(new TextDecoderStream())
        .getReader();
      const client = createClient({
        async call(request) {
          phone.stdin.write(`${request}\n`);
          await phone.stdin.flush();
          let data = "";
          while (!data.endsWith("\n")) {
            const chunk = await reader.read();
            if (chunk.done) throw Error("Native bridge stopped");
            data += chunk.value;
          }
          return data;
        },
      });
      await client.open();
      expect(client.snapshot()).toEqual({
        phase: "connected",
        deviceId: "phone",
      });
      for (
        let i = 0;
        i < 200 && !(await core.call("network.list")).peers[0].online;
        i++
      )
        await Bun.sleep(25);
      let requestId = 0;
      const call = async <T = unknown>(method: string, params: object = {}) => {
        const reply = await client.send(
          JSON.stringify({
            id: ++requestId,
            method: "network.call",
            params: { peer: "desk", method, params },
          }),
        );
        if (reply.error) throw Error(reply.error);
        return reply.result as T;
      };
      expect(await call("market.list")).toMatchObject({
        configured: true,
        revision: 1,
      });
      await expect(
        call("market.install", { ...first.args, url: "file:///untrusted" }),
      ).rejects.toThrow("Unexpected plugin parameter");
      await call("market.install", first.args);
      await core.plugin(id, "add", { body: "saved" });
      await call("market.enable", { id, enabled: false });
      await expect(core.plugin(id, "list")).rejects.toEqual(
        error("plugin_not_found"),
      );
      await call("market.enable", { id, enabled: true });
      const next = market.publish(2, "1.2.0");
      await call("market.install", next.args);
      expect(await call("market.list")).toMatchObject({
        plugins: [
          {
            installed: "1.2.0",
            rollback: { version: "1.1.0", permissions: ["db.own"] },
          },
        ],
      });
      await expect(
        call("market.rollback", { id, version: "1.0.0" }),
      ).rejects.toThrow("Untrusted");
      await call("market.rollback", { id, version: "1.1.0" });
      expect(await core.plugin(id, "list")).toEqual({
        version: "1.1.0",
        notes: [{ body: "saved", pinned: 0 }],
      });
      expect(await call("market.list")).toMatchObject({
        revision: 2,
        plugins: [{ installed: "1.1.0", rollback: null }],
      });
      const plugin = { id: "inf.provider-codex", enabled: false };
      expect(await call("plugins.enable", plugin)).toEqual(plugin);
      await expect(
        call("plugins.enable", { id: "inf.projects", enabled: false }),
      ).rejects.toThrow("required");
      const optional = { id: "inf.chat-assist", enabled: false };
      expect(await call("views.enable", optional)).toEqual(optional);
      await expect(
        call("views.enable", { id: "inf.workbench", enabled: false }),
      ).rejects.toThrow("required");
      const state = await call<{
        views: { id: string; version?: string; digest?: string }[];
        revision: number;
        publisher?: string;
      }>("views.list");
      expect(state.views).toContainEqual(
        expect.objectContaining({
          ...optional,
          bundled: true,
          required: false,
        }),
      );
      expect((await core.call("state.snapshot")).viewsRevision).toEqual(
        state.revision,
      );
      expect(state.revision).toBeGreaterThan(0);
      expect(JSON.stringify(state)).not.toContain(market.profile);
      expect(state.publisher).toBeUndefined();
      // Distributions built without the private signing key have no fetchable UI.
      const bundled = state.views.find((v) => v.id === "inf.chat-view");
      expect(bundled).toBeDefined();
      if (bundled?.version) {
        const { envelope } = await call<{ envelope: string }>("views.get", {
          id: bundled.id,
          version: bundled.version,
        });
        expect(
          new Bun.CryptoHasher("sha256").update(envelope).digest("hex"),
        ).toEqual(bundled.digest);
        expect(JSON.parse(JSON.parse(envelope).payload).manifest.id).toBe(
          bundled.id,
        );
      }
      await expect(
        call("views.get", { id: "../mesh.json", version: "1.0.0" }),
      ).rejects.toThrow("Unknown");
      await expect(
        call("views.install", {
          id: optional.id,
          version: "2.0.0",
          envelope: "injected",
        }),
      ).rejects.toThrow("Unexpected plugin parameter");
      for (const method of [
        "secrets.set",
        "binaries.bind",
        "network.call",
        "market.trust",
        "views.publish",
      ]) {
        await expect(call(method)).rejects.toThrow("not authorized");
      }
      await stop(core);
      const restored = market.launch(true);
      expect((await restored.call("views.list")).views).toContainEqual(
        expect.objectContaining(optional),
      );
      expect((await restored.plugin(id, "list")).version).toBe("1.1.0");
    } finally {
      phone.kill();
      await phone.exited;
    }
  } finally {
    server.kill();
    await server.exited;
  }
}, 25000);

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
