import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { chmod, mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { newProfile, productionCatalog, root, start } from "./harness";

const codex = "inf.provider-codex";
const notes = "inf.provider-notes";
type Entry = {
  id: string;
  enabled: boolean;
  configured: boolean;
  bindingRevision: number;
  required: boolean;
};

const discovery = test.skipIf(process.platform === "win32");
const mockCli = '#!/bin/sh\necho invoked > "$HOME/invoked"\n';
const freehandRelease =
  ".freehand-versions/build.a1B2c3D4/tools/freehand-ai/bin/freehand";

async function installation(
  claude: "local" | "workspace" | "nvm" = "local",
  freehand = freehandRelease,
) {
  const home = await realpath(newProfile());
  const bin = join(home, ".local/bin");
  const env = {
    ...process.env,
    HOME: home,
    PATH: `.:relative:${join(home, "workspace/bin")}`,
    INF_DISABLE_PROVIDER_DISCOVERY: "0",
  };
  const install = async (path: string, mode = 0o700) => {
    await Bun.write(path, mockCli);
    await chmod(path, mode);
  };
  // Shadow every system location, even on a developer machine with these installed.
  for (const name of ["agent", "agy", "gh", "inf-dots"])
    await install(join(bin, name));
  await install(join(bin, freehand));
  await symlink(join(bin, freehand), join(bin, "freehand"));
  if (claude === "workspace") {
    const path = join(home, "workspace/bin/claude");
    await install(path);
    await symlink(path, join(bin, "claude"));
  } else if (claude === "local") {
    await install(join(bin, "claude"));
  }
  const standalone = join(
    home,
    ".codex/packages/standalone/releases/test/bin/codex",
  );
  await install(standalone);
  await symlink(standalone, join(bin, "codex"));
  return { home, bin, env, install, standalone };
}

async function restrictedGrant(profile: string, standalone: string) {
  const grants = join(profile, "trusted-binaries.json");
  await Bun.write(
    grants,
    JSON.stringify([
      {
        plugin: codex,
        version: "0.1.0",
        binary: "codex",
        source: "installed",
        operation: "session",
        path: standalone,
        policy: { args: ["app-server"], mode: "stdio" },
        sha256: new Bun.CryptoHasher("sha256").update(mockCli).digest("hex"),
      },
    ]),
  );
  await chmod(grants, 0o600);
}

type Tool = Pick<Entry, "configured" | "bindingRevision"> & {
  binary: string;
  path: string | null;
};
const byBinary = (tools: Tool[]) =>
  Object.fromEntries(tools.map((tool) => [tool.binary, tool]));

discovery(
  "GitHub discovers the local CLI and sends only GraphQL JSON over stdin",
  async () => {
    const { home, bin, env } = await installation();
    const path = join(bin, "gh");
    await Bun.write(
      path,
      `#!/bin/sh
set -eu
test "$*" = "api --hostname github.com --method POST graphql --input - --jq ."
test -z "\${GH_TOKEN:-}" && test -z "\${GITHUB_TOKEN:-}"
IFS= read -r request
case "$request" in
  *"query Viewer "*) echo '{"data":{"viewer":{"id":"U_1","login":"fixture"}}}' ;;
  *"query Work"*"infViewer:"*"repo:org/code is:pr is:open"*) echo '{"data":{"infViewer":{"id":"U_1"},"search":{"nodes":[],"pageInfo":{"more":false,"cursor":null}}}}' ;;
  *) exit 1 ;;
esac
`,
    );
    const core = start(newProfile(), productionCatalog, {
      ...env,
      PATH: "/usr/bin:/bin",
      GH_TOKEN: "test",
      GITHUB_TOKEN: "test",
    });
    try {
      const plugin = "inf.github";
      expect(byBinary(await core.call("binaries.list")).gh).toMatchObject({
        configured: true,
        path,
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
      const { configured, revision } = await core.plugin(plugin, "status");
      expect(configured).toBe(true);
      expect(revision).toBe("gh:U_1");
      const projectRoot = join(home, "code");
      await mkdir(projectRoot);
      for (const args of [
        ["init", "--quiet", "--template="],
        ["remote", "add", "origin", "git@github.com:org/code.git"],
      ]) {
        const proc = Bun.spawnSync([
          "/usr/bin/git",
          "-C",
          projectRoot,
          ...args,
        ]);
        expect(proc.exitCode).toBe(0);
      }
      await core.plugin("inf.projects", "open", {
        path: projectRoot,
        title: "Project",
      });
      const { projects } = await core.plugin(plugin, "projects", { revision });
      expect(projects).toMatchObject([{ repo: "org/code", path: projectRoot }]);
      const work = {
        revision,
        repos: ["org/code"],
        kind: "pr",
        state: "OPEN",
        query: "",
      };
      expect(await core.plugin(plugin, "work", work)).toEqual({
        nodes: [],
        next: null,
      });
      await expect(
        core.plugin(plugin, "work", { ...work, repos: ["other/org"] }),
      ).rejects.toBeDefined();
      // Swapping the executable must not grant the replacement access.
      await Bun.write(path, mockCli);
      expect(await core.plugin(plugin, "status")).toMatchObject({
        configured: false,
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "a bundled version upgrade renews only identical standard installations and honors disconnect",
  async () => {
    const { home, bin, env, install, standalone } = await installation();
    const profile = newProfile();
    const github = { plugin: "inf.github", binary: "gh" };
    const manual = join(home, "custom-claude");
    await install(manual);
    let core = start(profile, productionCatalog, env);
    let before: Record<string, Tool>;
    try {
      await core.call("binaries.bind", {
        plugin: "inf.provider-claude",
        binary: "claude",
        path: manual,
      });
      before = byBinary(await core.call("binaries.list"));
      for (const name of ["gh", "claude", "codex", "agy", "inf-dots"])
        expect(before[name].configured).toBe(true);
    } finally {
      await core.stop();
    }

    // Reproduce the previous host's pins in this offline fixture. The custom
    // path has identical bytes, Codex changed on disk, agy previously had a
    // smaller policy and the Dots pin is newer than the running host.
    const db = new Database(join(profile, "core.sqlite"), { create: false });
    try {
      db.run(`UPDATE native_bindings SET version=CASE binary
                WHEN 'gh' THEN '1.0.1' WHEN 'inf-dots' THEN '99.0.0' ELSE '0.0.1' END`);
      db.run(
        "UPDATE native_bindings SET operations=json_remove(operations,'$.limits') WHERE binary='agy'",
      );
    } finally {
      db.close();
    }
    await Bun.write(standalone, `${mockCli}# changed\n`);

    core = start(profile, productionCatalog, env);
    try {
      const tools = byBinary(await core.call("binaries.list"));
      expect(tools.gh).toMatchObject({
        configured: true,
        path: join(bin, "gh"),
      });
      expect(tools.gh.bindingRevision).toBeGreaterThan(
        before.gh.bindingRevision,
      );
      for (const name of ["claude", "codex", "agy", "inf-dots"])
        expect(tools[name]).toMatchObject({
          configured: false,
          path: before[name].path,
          bindingRevision: before[name].bindingRevision,
        });
      expect(byBinary(await core.call("binaries.discover"))).toEqual(tools);
      await core.call("binaries.unbind", github);
    } finally {
      await core.stop();
    }
    core = start(profile, productionCatalog, env);
    try {
      expect(byBinary(await core.call("binaries.discover")).gh).toMatchObject({
        path: null,
        configured: false,
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "extending the Codex session keeps the path but requires a fresh approval",
  async () => {
    const { env, standalone } = await installation();
    const profile = newProfile();
    const first = start(profile, productionCatalog, env);
    let before: Tool;
    try {
      before = byBinary(await first.call("binaries.list")).codex;
      expect(before).toMatchObject({ configured: true, path: standalone });
    } finally {
      await first.stop();
    }

    const db = new Database(join(profile, "core.sqlite"), { create: false });
    try {
      db.run(`UPDATE native_bindings SET version='0.1.3',
                operations=json_set(operations,'$.session.timeoutMs',300000)
              WHERE binary='codex'`);
    } finally {
      db.close();
    }

    const core = start(profile, productionCatalog, env);
    try {
      const current = async () =>
        byBinary(await core.call("binaries.list")).codex;
      expect(await current()).toMatchObject({
        path: standalone,
        configured: false,
        bindingRevision: before.bindingRevision,
        operations: { session: { timeoutMs: 172800000 } },
      });
      await expect(core.plugin(codex, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      await core.call("binaries.bind", {
        plugin: codex,
        binary: "codex",
        path: standalone,
      });
      const approved = await current();
      expect(approved.configured).toBe(true);
      expect(approved.bindingRevision).toBeGreaterThan(before.bindingRevision);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "disabled plugins, restricted grants and non-bundled versions block pin refresh",
  async () => {
    const { home, env, standalone } = await installation();
    const profile = newProfile();
    const first = start(profile, productionCatalog, env);
    let before: Record<string, Tool>;
    try {
      before = byBinary(await first.call("binaries.list"));
      await first.call("plugins.enable", { id: "inf.github", enabled: false });
    } finally {
      await first.stop();
    }
    const db = new Database(join(profile, "core.sqlite"), { create: false });
    try {
      db.run("UPDATE native_bindings SET version='0.0.1'");
      db.run(
        "UPDATE native_binding_revisions SET revision=0 WHERE plugin='inf.provider-antigravity'",
      );
    } finally {
      db.close();
    }
    await restrictedGrant(profile, standalone);
    const catalog = await Bun.file(productionCatalog).json();
    for (const { manifest } of catalog)
      if (manifest.id === "inf.provider-claude") manifest.version = "99.0.0";
    const file = join(home, "catalog.json");
    await Bun.write(file, JSON.stringify(catalog));
    const core = start(profile, file, env);
    try {
      const tools = byBinary(await core.call("binaries.discover"));
      for (const name of ["gh", "codex", "claude", "agy"])
        expect(tools[name]).toMatchObject({
          path: before[name].path,
          configured: false,
          bindingRevision: name === "agy" ? 0 : before[name].bindingRevision,
        });
      await core.call("plugins.enable", { id: "inf.github", enabled: true });
      expect(byBinary(await core.call("binaries.list")).gh.configured).toBe(
        true,
      );
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "discovers bundled CLIs without launching them, preserves disconnects and manual paths",
  async () => {
    const { home, bin, env, standalone, install } = await installation();
    const profile = newProfile();
    let core = start(profile, productionCatalog, env);
    try {
      const tools = byBinary(await core.call("binaries.list"));
      expect(tools.agent).toMatchObject({
        configured: false,
        bindingRevision: 0,
      });
      expect(tools.freehand).toMatchObject({
        configured: true,
        path: join(bin, freehandRelease),
      });
      expect(tools.freehand.bindingRevision).toBeGreaterThan(0);
      for (const name of ["codex", "claude", "agy"]) {
        expect(tools[name]).toMatchObject({
          configured: true,
          path: name === "codex" ? standalone : join(bin, name),
        });
        expect(tools[name].bindingRevision).toBeGreaterThan(0);
      }
      const snapshot = await core.call("state.snapshot");
      expect(JSON.stringify(snapshot)).not.toContain(home);
      expect(
        snapshot.plugins.find((item: Entry) => item.id === codex),
      ).toMatchObject({
        configured: true,
        bindingRevision: tools.codex.bindingRevision,
      });
      const manual = join(home, "manual-claude");
      await install(manual);
      const binding = await core.call("binaries.bind", {
        plugin: "inf.provider-claude",
        binary: "claude",
        path: manual,
      });
      await core.call("binaries.unbind", {
        plugin: "inf.provider-antigravity",
        binary: "agy",
      });
      // Do not silently bless a modified executable on restart or refresh.
      await Bun.write(standalone, `${mockCli}# changed\n`);
      await core.stop();
      core = start(profile, productionCatalog, env);
      const refreshed = byBinary(await core.call("binaries.discover"));
      expect(refreshed.agy).toMatchObject({ configured: false, path: null });
      expect(refreshed.agy.bindingRevision).toBeGreaterThan(
        tools.agy.bindingRevision,
      );
      expect(refreshed.claude).toMatchObject({
        path: manual,
        bindingRevision: binding.bindingRevision,
      });
      expect(refreshed.codex.bindingRevision).toBe(tools.codex.bindingRevision);
      await expect(core.plugin(codex, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "local enable and explicit refresh skip unsafe files, workspace symlinks and disabled providers",
  async () => {
    const { home, bin, env } = await installation(
      "workspace",
      ".freehand-versions/build.a1B2c3D4/project/tools/freehand-ai/bin/freehand",
    );
    const profile = newProfile();
    const workspace = join(home, "workspace/bin");
    await chmod(join(bin, "agy"), 0o777);
    const disabled = start(profile, productionCatalog);
    try {
      await disabled.call("plugins.enable", { id: codex, enabled: false });
    } finally {
      await disabled.stop();
    }
    const core = start(profile, productionCatalog, env);
    try {
      const initial = byBinary(await core.call("binaries.list"));
      expect(initial.codex.bindingRevision).toBe(0);
      expect(initial.agy.bindingRevision).toBe(0);
      expect(initial.claude.bindingRevision).toBe(0);
      expect(initial.freehand.bindingRevision).toBe(0);
      await chmod(join(bin, "agy"), 0o700);
      const refreshed = byBinary(await core.call("binaries.discover"));
      expect(refreshed.agy.configured).toBe(true);
      expect(refreshed.codex.bindingRevision).toBe(0);
      await core.call("plugins.enable", { id: codex, enabled: true });
      expect(byBinary(await core.call("binaries.list")).codex.configured).toBe(
        true,
      );
      await expect(
        core.call("binaries.discover", { path: workspace }),
      ).rejects.toMatchObject({
        code: "invalid_params",
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "recognizes an active nvm install while preserving a restricted owner grant",
  async () => {
    const { home, env, install, standalone } = await installation("nvm");
    const node = join(home, ".nvm/versions/node/v22.11.0");
    const cli = join(node, "lib/node_modules/@anthropic-ai/claude-code/cli.js");
    await install(join(home, "workspace/bin/claude"));
    await install(cli);
    await mkdir(join(node, "bin"));
    await symlink(cli, join(node, "bin/claude"));
    env.PATH += `:${join(node, "bin")}`;

    const profile = newProfile();
    await restrictedGrant(profile, standalone);
    const core = start(profile, productionCatalog, env);
    try {
      const tools = byBinary(await core.call("binaries.list"));
      expect(tools.claude.path).toBe(cli);
      expect(tools.codex.bindingRevision).toBe(0);
      await expect(core.plugin(codex, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      expect(await Bun.file(join(home, "invoked")).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

discovery(
  "a custom catalog cannot opt in ACP or expand a bundled CLI's operation policy",
  async () => {
    const { home, env } = await installation();
    const catalog = await Bun.file(productionCatalog).json();
    for (const { manifest } of catalog) {
      if (manifest.id === "inf.provider-acp")
        manifest.binaries.agent.autoDiscover = true;
      if (manifest.id === codex)
        manifest.binaries.codex.operations.check.args.push("--other");
    }
    const file = join(home, "catalog.json");
    await Bun.write(file, JSON.stringify(catalog));
    const core = start(newProfile(), file, env);
    try {
      const tools = byBinary(await core.call("binaries.list"));
      expect(tools.agent.bindingRevision).toBe(0);
      expect(tools.codex.bindingRevision).toBe(0);
      expect(tools.claude.configured).toBe(true);
    } finally {
      await core.stop();
    }
  },
);

test("desktop ships real adapters, excludes the fixture and enforces disabled state after restart", async () => {
  const profile = newProfile();
  let core = start(profile, productionCatalog);
  const flip = (id: string, enabled: boolean) =>
    core.call("plugins.enable", { id, enabled });
  const state = async () =>
    (await core.call("state.snapshot")).plugins as Entry[];
  try {
    const ids = (items: Entry[]) => items.map((p) => p.id);
    const bundled = await state();
    const tools = byBinary(await core.call("binaries.list"));
    const session = { mode: "stdio", timeoutMs: 48 * 60 * 60 * 1000 };
    expect(tools).toMatchObject({
      codex: {
        operations: {
          session,
          check: { timeoutMs: 15000 },
          assist: { timeoutMs: 28000 },
        },
      },
      agent: { operations: { session, catalog: { timeoutMs: 12000 } } },
      agy: {
        operations: {
          session,
          catalog: { timeoutMs: 20000 },
          limits: { timeoutMs: 20000 },
        },
      },
      claude: { operations: { prompt: session } },
      freehand: {
        operations: {
          session: { ...session, args: ["acp"], cwd: "workspace" },
        },
      },
    });
    expect(ids(bundled)).not.toContain("inf.provider-test");
    expect(
      ids(
        (
          await Bun.file(
            join(root, "plugins-marketplace/marketplace.json"),
          ).json()
        ).plugins,
      ),
    ).not.toContain("inf.provider-test");
    expect(ids(bundled.filter((p) => !p.required)).sort()).toEqual([
      "inf.ask-user-question",
      "inf.computer-use",
      "inf.concurrency-limit",
      "inf.dots",
      "inf.git",
      "inf.github",
      "inf.inf-control",
      "inf.inline-vis",
      "inf.local-network",
      "inf.mcp",
      "inf.memory",
      "inf.provider-acp",
      "inf.provider-antigravity",
      "inf.provider-claude",
      codex,
      "inf.provider-freehand",
      "inf.push-notifications",
      "inf.theme-assist",
    ]);
    expect(bundled.find((p) => p.id === "inf.dots")).toMatchObject({
      configured: false,
      provider: { id: "inf.dots", name: "Dots" },
    });
    expect(
      bundled.find((p) => p.id === "inf.provider-antigravity"),
    ).toMatchObject({
      enabled: true,
      configured: false,
      provider: { id: "inf.provider-antigravity", name: "Antigravity" },
    });
    for (const id of ["inf.projects", "inf.conversation"])
      await expect(flip(id, false)).rejects.toMatchObject({
        code: "plugin_required",
      });
    const { chat } = await core.open();
    const chatId = chat.id;
    expect(await core.conversation("getProvider", { chatId })).toMatchObject({
      providerId: notes,
    });
    await core.conversation("setProvider", {
      chatId,
      providerId: codex,
      expectedRevision: 0,
    });
    await flip(codex, false);
    const before = (await core.call("state.snapshot")).cursor;
    await flip(codex, false);
    expect((await core.call("state.snapshot")).cursor).toBe(before);
    await core.stop();
    core = start(profile, productionCatalog);
    expect((await state()).find((p) => p.id === codex)).toMatchObject({
      enabled: false,
      configured: false,
    });
    expect(await core.conversation("getProvider", { chatId })).toMatchObject({
      providerId: codex,
    });
    await expect(core.plugin(codex, "preferences")).rejects.toMatchObject({
      code: "plugin_disabled",
    });
    for (const method of ["send", "queue"])
      await expect(
        core.conversation(method, {
          chatId,
          providerId: codex,
          operationId: method,
          text: "keep draft",
        }),
      ).rejects.toMatchObject({ code: "plugin_disabled" });
    expect((await core.call("state.snapshot")).turns).toEqual([]);
    await flip(codex, true);
    expect(await core.plugin(codex, "preferences")).toMatchObject({
      model: "",
    });
  } finally {
    await core.stop();
  }
});

test.skipIf(process.platform === "win32")(
  "binding determines picker availability, toggles preserve it and limits omit account data",
  async () => {
    const profile = newProfile();
    const path = join(profile, "codex");
    await Bun.write(
      path,
      `#!${process.execPath} --no-env-file
 for await(const line of console){
 const {id,method}=JSON.parse(line);
 if(method==="initialized")continue;
 const primary={usedPercent:7,resetsAt:4096000000,windowDurationMins:300};
 const result=method==="initialize"?{}:method==="account/rateLimits/read"?{
   accountId:"do-not-expose",rateLimits:{primary},rateLimitsByLimitId:{codex:{limitId:"codex",credits:{balance:"private"},primary,secondary:{usedPercent:42,windowDurationMins:10080}}}
 }:null;
 if(result===null)throw Error(method);
 console.log(JSON.stringify({id,result}));
 }`,
    );
    await chmod(path, 0o700);
    const core = start(profile, productionCatalog);
    const binding = { plugin: codex, binary: "codex" };
    const info = async () =>
      (await core.call("plugins.list")).find((p: Entry) => p.id === codex);
    try {
      expect(await info()).toMatchObject({ configured: false, enabled: true });
      await core.call("binaries.bind", { ...binding, path });
      expect(await info()).toMatchObject({ configured: true, enabled: true });
      await core.call("plugins.enable", { id: codex, enabled: false });
      expect(await info()).toMatchObject({ configured: true, enabled: false });
      await expect(core.plugin(codex, "limits")).rejects.toMatchObject({
        code: "plugin_disabled",
      });
      await core.call("plugins.enable", { id: codex, enabled: true });
      expect(await core.plugin(codex, "limits")).toEqual({
        windows: [
          {
            name: "5h",
            usedPercent: 7,
            resetsAt: 4096000000,
            windowDurationMins: 300,
          },
          { name: "7d", usedPercent: 42, windowDurationMins: 10080 },
        ],
      });
      await core.call("binaries.unbind", binding);
      expect(await info()).toMatchObject({ configured: false, enabled: true });
    } finally {
      await core.stop();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "rebinding a provider updates only its public revision, even for the same path and bytes",
  async () => {
    const profile = newProfile();
    const binding = { plugin: codex, binary: "codex" };
    const executable = join(profile, "private-codex-path");
    const replacement = join(profile, "different-codex-path");
    for (const path of [executable, replacement]) {
      await Bun.write(path, "#!/bin/sh\nexit 1\n");
      await chmod(path, 0o700);
    }
    let core = start(profile, productionCatalog);
    async function check(bindingRevision: number, configured: boolean) {
      const { plugins, cursor } = await core.call("state.snapshot");
      const listed = await core.call("plugins.list");
      expect(plugins).toEqual(listed);
      expect(plugins.find((p: Entry) => p.id === codex)).toMatchObject({
        configured,
        bindingRevision,
      });
      expect(
        plugins.filter((p: Entry) => p.id !== codex && p.bindingRevision !== 0),
      ).toEqual([]);
      const entries = await core.call("binaries.list");
      expect(
        entries.find(
          (b: typeof binding) =>
            b.plugin === codex && b.binary === binding.binary,
        ),
      ).toMatchObject({ bindingRevision, configured });
      return cursor;
    }
    try {
      await check(0, false);
      const bind = (path: string) =>
        core.call("binaries.bind", { ...binding, path });
      const first = await bind(executable);
      expect(first.bindingRevision).toBeGreaterThan(0);
      await check(first.bindingRevision, true);
      const again = await bind(executable);
      expect(again.sha256).toBe(first.sha256);
      expect(again.bindingRevision).toBeGreaterThan(first.bindingRevision);
      const before = await check(again.bindingRevision, true);
      await expect(bind(join(profile, "missing"))).rejects.toMatchObject({
        code: "not_found",
      });
      expect(await check(again.bindingRevision, true)).toBe(before);
      const other = await bind(replacement);
      expect(other.bindingRevision).toBeGreaterThan(again.bindingRevision);
      await core.stop();
      core = start(profile, productionCatalog);
      await check(other.bindingRevision, true);
      const snapshot = await core.call("state.snapshot");
      const events = await core.call("events.list", { after: 0 });
      const published = JSON.stringify({ snapshot, events });
      for (const privateValue of [first.path, other.path, first.sha256])
        expect(published).not.toContain(privateValue);
      expect(
        events.filter((e: { kind: string }) => e.kind === "binary.bound"),
      ).toEqual(
        [first, again, other].map(({ bindingRevision }) => ({
          seq: bindingRevision,
          kind: "binary.bound",
          data: binding,
        })),
      );
      await core.call("binaries.unbind", binding);
      const [{ seq }] = await core.call("events.list", {
        after: snapshot.cursor,
      });
      expect(seq).toBeGreaterThan(other.bindingRevision);
      await check(seq, false);
      const rebound = await bind(executable);
      expect(rebound.bindingRevision).toBeGreaterThan(seq);
      await check(rebound.bindingRevision, true);
    } finally {
      await core.stop();
    }
  },
);

test("queued messages keep a provider enabled until explicitly removed", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const chatId = chat.id;
    const turn = await core.conversation("send", {
      chatId,
      providerId: "inf.provider-test",
      operationId: "hold",
      text: "/ask",
    });
    await core.waitFor(turn.id, "waiting_for_input");
    const item = await core.conversation("queue", {
      chatId,
      providerId: codex,
      operationId: "enqueue",
      text: "pending",
    });
    const disable = () =>
      core.call("plugins.enable", { id: codex, enabled: false });
    await expect(disable()).rejects.toMatchObject({ code: "plugin_busy" });
    await core.conversation("dequeue", { chatId, id: item.id });
    expect(await disable()).toEqual({ id: codex, enabled: false });
  } finally {
    await core.stop();
  }
});
