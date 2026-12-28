import { expect, mock, test } from "bun:test";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { community, communityIndex } from "@inf.codes/plugin-sdk/community";
import type { Json } from "@inf.codes/plugin-sdk/rpc";
import { pluginCommand } from "../src/marketplace";
import { Registry } from "../src/marketplace-registry";

const offer = {
  id: "reports",
  title: "Reports",
  version: "1.0.0",
  category: "Tools",
  source: "path:reports",
  description: "Collect machine diagnostics",
  tags: ["capacity"],
};
const manifest = {
  api: 1,
  id: offer.id,
  title: offer.title,
  version: offer.version,
  methods: ["status"],
  calls: ["node.ping"],
};

function scratch() {
  return mkdtemp(join(tmpdir(), "inf-codes-marketplace-"));
}

function save(home: string, plugins: unknown[], name = "team") {
  return Bun.write(
    join(home, "marketplace.json"),
    JSON.stringify({ name, plugins }),
  );
}

function rpc(approved: Json = {}) {
  const mutations: { method: string; payload: Json; target?: string }[] = [];
  return {
    mutations,
    async call(
      plugin: string,
      method: string,
      payload: Json = null,
      target?: string,
    ) {
      expect(plugin).toBe("plugins");
      if (method === "list") return approved;
      mutations.push({ method, payload, target });
      return null;
    },
  };
}

function builtin(id: string, required = false) {
  return {
    manifest: { ...manifest, id, title: "Диагностика", slot: null },
    status: required ? "enabled" : "available",
    required,
    digest: null,
    revision: 0,
    writer: "",
    listing: {
      marketplace: "inf.codes",
      source: `builtin:${id}`,
      description: "Сводка",
      category: "Система",
      tags: ["статистика"],
      locales: {
        en: {
          title: "Overview",
          description: "Machine metrics",
          category: "System",
          tags: ["monitoring"],
        },
      },
    },
  };
}

test("registry survives restart and keeps the last good catalog when a refresh fails", async () => {
  const home = await scratch();
  await save(home, [offer]);
  {
    using registry = new Registry(home);
    await registry.command("add", `path:${home}`);
    await expect(registry.command("add", `path:${home}`)).rejects.toThrow(
      "already registered",
    );
  }
  using registry = new Registry(home);
  const previous = registry.saved();
  expect(previous[0].plugins[0].id).toBe(offer.id);
  await save(home, [offer, offer]);
  await expect(registry.command("refresh")).rejects.toThrow("duplicate");
  expect(registry.saved()).toEqual(previous);
  await save(home, [offer], "new-name");
  await expect(registry.command("refresh", "team")).rejects.toThrow(
    "changed its name",
  );
  await registry.command("disable", "team");
  await registry.command("refresh");
  await expect(registry.command("enable", "team")).rejects.toThrow(
    "changed its name",
  );
  expect(registry.saved()[0].enabled).toBe(false);
  await save(home, [{ ...offer, version: "2" }]);
  await registry.command("enable", "team");
  expect(registry.saved()[0].plugins[0].version).toBe("2");
  await registry.command("remove", "team");
  expect(await registry.command("list")).toEqual([
    { name: "inf.codes", source: "builtin:inf.codes", enabled: true },
  ]);
  expect(await Bun.file(join(home, "marketplace.json")).exists()).toBe(true);
});

test("the built-in marketplace cannot be changed and invalid catalogs are rejected", async () => {
  const home = await scratch();
  using registry = new Registry(home);
  for (const method of ["remove", "disable", "refresh", "enable"])
    await expect(registry.command(method, "inf.codes")).rejects.toThrow(
      "official",
    );
  await save(home, [offer], "inf.codes");
  await expect(registry.command("add", `path:${home}`)).rejects.toThrow(
    "reserved",
  );
  for (const entry of [
    { ...offer, source: "path:../another" },
    { ...offer, source: "path:/absolute" },
    { ...offer, source: "path:." },
    { ...offer, source: "https://cdn.example.org/no-hash" },
    {
      ...offer,
      source: "https://cdn.example.org/bundle?private=1",
      sha256: "a".repeat(64),
    },
    { ...offer, source: "http://unsafe.example.org/bundle" },
    { ...offer, tags: ["я".repeat(33)] },
    { ...offer, id: "another.id" },
  ]) {
    await save(home, [entry]);
    await expect(registry.command("add", `path:${home}`)).rejects.toThrow();
  }
  expect(registry.saved()).toBeEmpty();
});

test("search includes translations, blocked IDs, and the origin of each offer", async () => {
  const home = await scratch();
  using registry = new Registry(home);
  await save(home, [{ ...offer, id: "chat-list" }]);
  await registry.command("add", `path:${home}`);
  const { call, mutations } = rpc({
    "chat-list": builtin("chat-list"),
    chats: builtin("chats", true),
  });
  expect(
    await pluginCommand(registry, call, "search", "MONITORING система", {}),
  ).toHaveLength(2);
  expect(
    await pluginCommand(registry, call, "info", "chat-list@team", {}),
  ).toMatchObject({
    marketplace: "team",
    status: "id-in-use",
    tags: ["capacity"],
  });
  await expect(
    pluginCommand(registry, call, "install", "chat-list@team", { yes: true }),
  ).rejects.toThrow("in use");
  await expect(
    pluginCommand(registry, call, "install", "chats", { yes: true }),
  ).rejects.toThrow("Protected");
  await pluginCommand(registry, call, "install", "chat-list@inf.codes", {
    target: "mac",
  });
  expect(mutations).toEqual([
    { method: "install", payload: { id: "chat-list" }, target: "mac" },
  ]);
  await registry.command("disable", "team");
  expect(
    await pluginCommand(registry, call, "search", "capacity", {}),
  ).toHaveLength(0);
});

test("local plugins require trust before compilation and only share relative sources", async () => {
  const home = await scratch();
  using registry = new Registry(home);
  await save(home, [offer]);
  await registry.command("add", `path:${home}`);
  await Bun.write(
    join(home, "reports/inf.codes.plugin.json"),
    JSON.stringify({ ...manifest, server: "server.ts" }),
  );
  const { call, mutations } = rpc();
  await expect(
    pluginCommand(registry, call, "install", "reports@team", {}),
  ).rejects.toThrow(/node\.ping[\s\S]*--yes/);
  await expect(
    pluginCommand(registry, call, "install", "reports", {
      yes: true,
      target: "mac",
    }),
  ).rejects.toThrow("without --target");
  expect(mutations).toBeEmpty();
  await Bun.write(
    join(home, "reports/server.ts"),
    "export default {status() {return true}}",
  );
  await pluginCommand(registry, call, "install", "reports@team", { yes: true });
  expect(mutations.map((m) => m.method)).toEqual(["import", "install"]);
  expect(mutations[0].payload).toMatchObject({
    listing: { marketplace: "team", source: "path:reports", tags: offer.tags },
    bundle: { manifest, server: expect.stringContaining("module.exports") },
  });
  expect(JSON.stringify(mutations)).not.toContain(home);
});

test("local package directories cannot escape their catalog via symlinks", async () => {
  const home = await scratch();
  const other = await scratch();
  await symlink(other, join(home, "reports"), "dir");
  using registry = new Registry(home);
  await save(home, [offer]);
  await registry.command("add", `path:${home}`);
  const { call, mutations } = rpc();
  await expect(
    pluginCommand(registry, call, "install", "reports", { yes: true }),
  ).rejects.toThrow("escapes");
  expect(mutations).toBeEmpty();
});

test("a plain ID activates an approved package without replacing it from the newer catalog", async () => {
  const home = await scratch();
  using registry = new Registry(home);
  await save(home, [{ ...offer, version: "2" }]);
  await registry.command("add", `path:${home}`);
  const { call, mutations } = rpc({
    reports: {
      manifest: { ...manifest, slot: null },
      required: false,
      digest: "a".repeat(64),
      writer: "mac",
      revision: 1,
      status: "available",
      listing: {
        source: offer.source,
        marketplace: "team",
        tags: offer.tags,
        description: offer.description,
        category: offer.category,
      },
    },
  });
  const results = await pluginCommand(registry, call, "search", "reports", {});
  expect(results).toHaveLength(1);
  expect(results).toMatchObject([
    { version: offer.version, availableVersion: "2" },
  ]);
  await pluginCommand(registry, call, "install", "reports", {
    target: "server",
  });
  expect(mutations).toEqual([
    { method: "install", payload: { id: "reports" }, target: "server" },
  ]);
});

test("multiple catalogs offering the same unapproved ID require an explicit origin", async () => {
  const home = await scratch();
  using registry = new Registry(home);
  for (const name of ["first", "second"]) {
    const root = await scratch();
    await save(root, [offer], name);
    await registry.command("add", `path:${root}`);
  }
  const { call, mutations } = rpc();
  await expect(
    pluginCommand(registry, call, "install", "reports", { yes: true }),
  ).rejects.toThrow("Specify id@marketplace");
  expect(mutations).toBeEmpty();
});

test("HTTPS refresh is metadata-only and installation checks bytes and manifest before approval", async () => {
  const catalog = "https://store.example.org/marketplace.json";
  const source = "https://store.example.org/reports.json";
  const contents = JSON.stringify({ manifest, server: "module.exports = {}" });
  let served = `${contents}\n`;
  const sha256 = new Bun.CryptoHasher("sha256").update(contents).digest("hex");
  let remoteOffer = { ...offer, source, sha256 };
  const fetcher = mock(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    if (url === catalog)
      return Response.json({ name: "team", plugins: [remoteOffer] });
    expect(url).toBe(source);
    return new Response(served);
  });
  using registry = new Registry(await scratch(), fetcher);
  await registry.command("add", catalog);
  await registry.command("refresh");
  const { call, mutations } = rpc();
  expect(
    await pluginCommand(registry, call, "search", "Tools", {}),
  ).toHaveLength(1);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([catalog, catalog]);
  await expect(
    pluginCommand(registry, call, "install", "reports", { yes: true }),
  ).rejects.toThrow("SHA-256 mismatch");
  served = contents;
  remoteOffer = { ...remoteOffer, version: "2" };
  await registry.command("refresh");
  await expect(
    pluginCommand(registry, call, "install", "reports", { yes: true }),
  ).rejects.toThrow("metadata");
  expect(mutations).toBeEmpty();
  remoteOffer = { ...remoteOffer, version: manifest.version };
  await registry.command("refresh");
  await pluginCommand(registry, call, "install", "reports", { yes: true });
  expect(mutations.map((m) => m.method)).toEqual(["import", "install"]);
});

test("remote catalogs cannot access local paths or exceed the download limit", async () => {
  const catalog = "https://store.example.org/marketplace.json";
  let response = Response.json({ name: "team", plugins: [offer] });
  using registry = new Registry(await scratch(), async () => response);
  await expect(registry.command("add", catalog)).rejects.toThrow(
    "local marketplace",
  );
  response = new Response("a".repeat(1024 * 1024 + 1));
  await expect(registry.command("add", catalog)).rejects.toThrow("too large");
  expect(registry.saved()).toBeEmpty();
});

test("community pins never change the owner and only explicit newer versions can replace an approval", async () => {
  const source = `https://raw.githubusercontent.com/example/reports/${"a".repeat(40)}/dist/plugin.json`;
  const version = "1.10.0";
  const bundle = JSON.stringify({
    manifest: { ...manifest, version },
    server: "module.exports = {}",
  });
  const sha256 = new Bun.CryptoHasher("sha256").update(bundle).digest("hex");
  const screenshots = [{ path: "shot.png", alt: "A report" }];
  const card = { ...offer, version, source, sha256, screenshots };
  const fetcher = mock(async (url: string) => {
    if (url === source) return new Response(bundle);
    return Response.json({ name: community, plugins: [card] });
  });
  using registry = new Registry(await scratch(), fetcher);
  await expect(
    registry.command("add", "https://example.org/community.json"),
  ).rejects.toThrow("Reserved");
  await registry.command("add", "community");
  const { call, mutations } = rpc();
  const spec = "reports@inf-community";
  expect(
    await pluginCommand(registry, call, "search", "example reports", {}),
  ).toMatchObject([{ id: "reports" }]);
  expect(await pluginCommand(registry, call, "info", spec, {})).toMatchObject({
    screenshots,
    sha256,
  });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "https://example.org/community.json",
    communityIndex,
  ]);
  await expect(
    pluginCommand(registry, call, "install", spec, {}),
  ).rejects.toThrow(sha256);
  await expect(
    pluginCommand(registry, call, "install", spec, {}),
  ).rejects.toThrow("We don't audit third-party plugins for safety");
  expect(mutations).toBeEmpty();
  await pluginCommand(registry, call, "install", spec, { yes: true });
  const listing = {
    marketplace: community,
    source: "https://github.com/example/reports",
    category: offer.category,
    description: offer.description,
    tags: offer.tags,
  };
  expect(mutations[0]).toMatchObject({
    method: "import",
    payload: { listing },
  });
  const approved = (v: string) =>
    rpc({
      reports: {
        ...builtin("reports"),
        listing,
        manifest: { ...manifest, version: v, slot: null },
        digest: "f".repeat(64),
      },
    });
  const old = approved("1.2.0");
  expect(
    await pluginCommand(registry, old.call, "search", "reports", {}),
  ).toMatchObject([{ availableVersion: version }]);
  await pluginCommand(registry, old.call, "install", spec, { yes: true });
  expect(old.mutations[0]).toMatchObject({
    method: "import",
    payload: { listing },
  });
  for (const current of [version, "2.0.0"]) {
    const saved = approved(current);
    await expect(
      pluginCommand(registry, saved.call, "install", spec, { yes: true }),
    ).rejects.toThrow("No newer");
    expect(saved.mutations).toBeEmpty();
  }
});
