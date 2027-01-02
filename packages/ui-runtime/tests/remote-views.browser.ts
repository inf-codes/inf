import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { newProfile, root } from "../../../apps/core/tests/harness";
import { version as clientVersion } from "../../../package.json";
import { Client, LocalViews, Registry, verifyRelease } from "../src";
import { mobileHarness } from "./mobile-harness";

const id = "studio.panel";
const permissions = ["chats.read"];
const serverPermissions = ["db.own", "projects.read"];
const { publicKey, privateKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});

function release(
  id: string,
  version: string,
  serverDigest?: string,
  minAppVersion?: string,
  slot = "workbench.tools/v1",
) {
  const manifest = {
    id,
    name: id,
    version,
    minAppVersion,
    permissions,
    ...(serverDigest !== undefined ? { unified: true, serverPermissions } : {}),
    requires: { uiApi: "^1.0.0", slots: [slot] },
  };
  const payload = JSON.stringify({
    manifest,
    js: `window.__INF_UI__.stage(${JSON.stringify(manifest)}, ui => ui.slots.add("${slot}", () => "${id}@${version}"))`,
    css: `:root { --${id.replaceAll(".", "-")}-version: "${version}"; }`,
    serverDigest,
  });
  const signature = sign("sha256", Buffer.from(payload), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  return JSON.stringify({ payload, signature });
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const key = publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");

test("the client enforces the signed minimum even when the host sends incompatible code", async () => {
  await expect(
    verifyRelease(release(id, "1.1.0", undefined, "98.0.0"), key),
  ).rejects.toThrow("This plugin requires Inf 98.0.0 or later");
  await expect(
    verifyRelease(release(id, "1.1.0", undefined, "1.0.0"), key),
  ).resolves.toMatchObject({ manifest: { id } });
});

test("a unified release must bind the server digest and cannot be applied through the legacy view catalog", async () => {
  for (const hash of ["", "A".repeat(64), "a".repeat(63), "z".repeat(64)]) {
    await expect(
      verifyRelease(release(id, "1.1.0", hash), key),
    ).rejects.toThrow("Incompatible UI release");
  }
  const signed = release(id, "1.1.0", digest("server"));
  const client = new Client(async () => ({ identity: { nodeId: "legacy" } }));
  const views = new LocalViews(new Registry("inf.workbench"), key, async () => [
    signed,
  ]);
  views.register(
    {
      id,
      version: "1.0.0",
      permissions,
      unified: true,
      serverPermissions,
      requires: { uiApi: "^1.0.0", slots: [] },
    },
    () => {},
  );
  await client.refresh();
  const stop = views.connect(client);
  await views.scan();
  expect(views.list()[0]).toMatchObject({
    version: "1.0.0",
    enabled: false,
    immutable: true,
  });
  expect(views.list()[0].candidate).toBeUndefined();
  await expect(views.update(id)).rejects.toThrow("Release changed");
  stop();
});

test("a delayed view catalog from a previous node cannot alter the current workspace", async () => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = new Client(async (method, { peer, method: routed }) => {
    expect(method).toBe("network.call");
    if (routed === "state.snapshot")
      return { identity: { nodeId: peer }, viewsRevision: 0 };
    if (routed !== "views.list") throw Error("Unexpected request");
    if (peer === "laptop") await delayed;
    return {
      revision: 0,
      views: [
        { id, enabled: peer === "desktop", required: false, bundled: true },
      ],
    };
  });
  const registry = new Registry("inf.workbench");
  const views = new LocalViews(registry, "", async () => []);
  views.register(
    {
      id,
      version: "1.0.0",
      permissions: [],
      requires: { uiApi: "^1.0.0", slots: [] },
    },
    () => {},
  );
  await client.selectNode("laptop");
  const stop = views.connect(client);
  const old = views.scan().catch((error) => error);
  await client.selectNode("desktop");
  await views.scan();
  release();
  expect(String(await old)).toContain("Computer changed");
  expect(views.list()[0].enabled).toBe(true);
  expect(views.notice).toBe("");
  stop();
});

test("Update on the phone retries the selected computer's signed interface without installing a server", async () => {
  const { browser, page, errors, connect } = await mobileHarness(key);
  const id = "inf.theme-assist";
  const version = "9.0.0";
  const envelope = release(
    id,
    version,
    digest("server"),
    "1.3.0",
    "chat.widgets/v1",
  );
  const official = { active: 0, localOnly: true, refreshIntervalSeconds: 0 };
  const calls: string[] = [];
  let checks = 0;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") return null;
      const request = params as {
        peer: string;
        method: string;
        params: object;
      };
      if (request.peer !== "desktop") throw Error("Wrong computer");
      switch (request.method) {
        case "state.snapshot":
          return {
            identity: { nodeId: "desktop" },
            projects: [],
            workspaces: [],
            chats: [],
            messages: [],
            turns: [],
            plugins: [
              {
                id,
                version,
                enabled: true,
                unified: true,
                permissions: serverPermissions,
              },
            ],
            viewsRevision: 1,
            cursor: 1,
            official,
          };
        case "market.list":
          return { revision: 1, plugins: [], official };
        case "market.refresh":
          checks++;
          calls.push(request.method);
          return official;
        case "views.list":
          expect(request.params).toEqual({ clientVersion });
          return {
            revision: 1,
            views: [
              {
                id,
                enabled: true,
                unified: true,
                bundled: true,
                bundledVersion: version,
                ...(checks >= 2 && {
                  version,
                  permissions,
                  serverPermissions,
                  digest: digest(envelope),
                }),
              },
            ],
          };
        case "views.get":
          calls.push(request.method);
          expect(request.params).toEqual({
            id,
            version,
            unified: true,
            clientVersion,
          });
          return { envelope };
        default:
          if (/^(views|market|plugins)\./.test(request.method))
            calls.push(request.method);
          return [];
      }
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Plugins").click();
    await page
      .getByText(/Plugin versions don't match: Theme suggestions/)
      .waitFor();
    await button("Update").click();
    await page
      .getByText(/matching signed plugin files in its local catalog/)
      .waitFor();
    expect(calls).toEqual(["market.refresh"]);
    await button("Update").click();
    await page.getByText("Plugin interfaces updated.").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
    expect(calls).toEqual(["market.refresh", "market.refresh", "views.get"]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);

test(
  "phone installs, disables and rolls back server and signed UI plugins on the selected node",
  () => exercise(false),
  30000,
);
test(
  "phone uses a single action for both halves of a signed plugin",
  () => exercise(true),
  30000,
);

async function exercise(unified: boolean) {
  const flags = unified ? { unified: true } : {};
  const home = newProfile();
  await Bun.write(join(home, "publisher.pub"), key);
  const build = Bun.spawnSync(["bun", "apps/mobile/embed.ts"], {
    cwd: root,
    env: { ...process.env, INF_VIEW_KEY_DIR: home, INF_MOBILE_DIST: home },
  });
  if (build.exitCode) throw Error(build.stderr.toString());
  const { html } = await Bun.file(join(home, "workbench.json")).json();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(4500);
    const origin = "https://mobile.inf.invalid/";
    await page.route(origin, (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    const plugin = {
      id: "studio.server",
      version: "2.0.0",
      name: "Lookup",
      source: "community",
      description: "Test",
      publisher: "Studio",
      permissions,
      installed: null as null | string,
      enabled: false,
      rollback: null as null | { version: string; permissions: string[] },
    };
    const builtin = {
      id: "inf.provider-acp",
      name: "ACP",
      version: "1.0.0",
      permissions,
      enabled: true,
      required: false,
    };
    const calls: object[] = [];
    let version = "1.0.0";
    let installed: string | null = null;
    let enabled = false;
    let revision = 0;
    let bad = true;
    const bundled = "inf.remote-panel";
    let pending: number | null = null;
    const official = () => ({
      active: pending ?? 1,
      pending,
      waiting: pending ? ["inf.provider-acp"] : [],
      blocked: [
        {
          id: "inf.future-server",
          name: "Future server",
          target: "computer",
          kind: "Server",
          minimum: "99.0.0",
          version: "2.0.0",
          current: "1.2.0",
        },
      ],
    });
    let activeBundle = "1.0.0";
    let failOnce = false;
    let reads = 0;
    const remote = (
      peer: string,
      method: string,
      params: Record<string, unknown>,
    ) => {
      const laptop = peer === "laptop";
      if (method === "events.list")
        return laptop && params.after !== revision ? [{ seq: revision }] : [];
      if (method === "state.snapshot")
        return {
          identity: { networkId: "demo", nodeId: peer, deviceId: peer },
          projects: [],
          workspaces: [],
          chats: [],
          messages: [],
          turns: [],
          plugins: laptop
            ? [
                builtin,
                ...(unified && installed
                  ? [
                      {
                        id,
                        unified,
                        version: installed,
                        enabled,
                        permissions: serverPermissions,
                        required: false,
                      },
                    ]
                  : []),
              ]
            : [],
          cursor: laptop ? revision : 0,
          viewsRevision: laptop ? revision : 0,
          official: laptop ? official() : undefined,
        };
      if (method === "views.list")
        return {
          revision: laptop ? revision : 0,
          views: laptop
            ? [
                {
                  id: "inf.future-page",
                  official: true,
                  bundled: false,
                  required: false,
                  enabled: false,
                  blocked: {
                    id: "inf.future-page",
                    name: "Future page",
                    description: "Future page description",
                    version: "1.0.0",
                    target: "client",
                    kind: "Interface",
                    minimum: "98.0.0",
                    current: params.clientVersion,
                  },
                },
                {
                  id: "inf.marketplace",
                  bundled: true,
                  required: false,
                  enabled: false,
                },
                {
                  id: bundled,
                  official: true,
                  bundled: true,
                  bundledVersion: activeBundle,
                  required: true,
                  enabled: true,
                  version: activeBundle,
                  permissions,
                },
                {
                  id,
                  ...flags,
                  serverPermissions: unified ? serverPermissions : undefined,
                  bundled: false,
                  required: false,
                  enabled,
                  installed,
                  version,
                  permissions,
                  rollback: installed
                    ? {
                        version: installed === "1.0.0" ? null : "1.0.0",
                        permissions,
                        serverPermissions: unified
                          ? serverPermissions
                          : undefined,
                      }
                    : null,
                  digest: digest(releaseText(version)),
                },
              ]
            : [],
        };
      if (method === "views.get") {
        expect(!!params.unified).toBe(params.id === id && unified);
        if (params.id === bundled) {
          reads++;
          if (failOnce) {
            failOnce = false;
            return { envelope: "{}" };
          }
        }
        const envelope =
          params.id === id
            ? releaseText(String(params.version))
            : release(String(params.id), String(params.version));
        return {
          envelope:
            bad && params.id === id
              ? envelope.replace("chats.read", "chats.write")
              : envelope,
        };
      }
      if (method === "market.refresh" && laptop) {
        pending = 2;
        return { active: 1, pending };
      }
      if (method === "market.list")
        return {
          revision: 7,
          plugins: laptop ? [plugin] : [],
          official: laptop ? official() : undefined,
        };
      if (
        [
          "views.install",
          "views.enable",
          "views.rollback",
          "market.install",
          "market.enable",
          "market.rollback",
          "plugins.enable",
        ].includes(method)
      ) {
        calls.push({ peer, method, params });
        if (!laptop) throw Error("Wrong target");
        if (method === "views.install" || method === "views.rollback") {
          installed = params.version as string | null;
          enabled = !!installed;
        } else if (method === "views.enable") enabled = !!params.enabled;
        else if (method === "market.install") {
          plugin.installed = plugin.version;
          plugin.enabled = true;
          plugin.rollback = { version: "1.0.0", permissions };
        } else if (method === "market.rollback") {
          plugin.installed = "1.0.0";
          plugin.rollback = null;
        } else if (method === "market.enable")
          plugin.enabled = !!params.enabled;
        else builtin.enabled = !!params.enabled;
        revision++;
        return {};
      }
      return [];
    };
    const releases = new Map(
      ["1.0.0", "1.1.0"].map((v) => [
        v,
        release(id, v, unified ? digest(`server-${v}`) : undefined),
      ]),
    );
    function releaseText(version: string) {
      const signed = releases.get(version);
      if (!signed) throw Error(`No signed release for ${version}`);
      return signed;
    }
    await page.exposeFunction("infPost", (message: string) => {
      const { id, method, params } = JSON.parse(message);
      if (method === "network.list")
        return {
          id,
          result: {
            mobile: true,
            configured: true,
            owner: false,
            deviceId: "phone",
            peers: ["laptop", "desktop"].map((deviceId) => ({
              deviceId,
              role: "node",
              online: true,
            })),
          },
        };
      if (method !== "network.call") return { id, error: "Select a node" };
      return { id, result: remote(params.peer, params.method, params.params) };
    });
    await page.addInitScript(() => {
      const view = window as unknown as Window & {
        infPost(
          message: string,
        ): Promise<{ id: number; result?: unknown; error?: string }>;
      };
      view.ReactNativeWebView = {
        postMessage(message) {
          void view.infPost(message).then((reply) => view.__infReply?.(reply));
        },
      };
    });
    await page.goto(origin);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const toggle = (name: string) =>
      page.getByRole("switch", { name, exact: true });
    const rail = page.getByRole("navigation", { name: "Tools" });
    const plugins = rail.getByRole("button", { name: "Plugins", exact: true });
    await rail.getByText(`${bundled}@1.0.0`).waitFor();
    if (!unified) {
      // A host upgrade replaces a bundled view without an explicit install.
      // Even if the first fetch fails, the open phone must retry on its own.
      const style = () =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue("--inf-remote-panel-version")
            .trim(),
        );
      expect(await style()).toBe('"1.0.0"');
      failOnce = true;
      activeBundle = "1.1.0";
      revision++;
      await rail.getByText(`${bundled}@1.1.0`).waitFor();
      expect(reads).toBe(3);
      expect(await style()).toBe('"1.1.0"');
      // Older hosts can resume with unchanged event and view cursors.
      activeBundle = "1.2.0";
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await rail.getByText(`${bundled}@1.2.0`).waitFor();
      expect(await style()).toBe('"1.2.0"');
      expect(calls).toEqual([]);
    }
    await plugins.click();
    await page.getByText(/Invalid publisher signature/).waitFor();
    expect(await button(`Details for ${id}`).count()).toBe(0);
    expect(await toggle("Disable inf.marketplace").count()).toBe(0);
    await toggle("Disable inf.provider-acp").click();
    await toggle("Enable inf.provider-acp").waitFor();
    bad = false;
    await button("Check for updates").click();
    await page.getByText(/Busy plugins will update automatically/).waitFor();
    await page.getByText(/Update Inf on the selected computer/).waitFor();
    await page.getByText(/Update Inf on this device/).waitFor();
    expect(await toggle("Enable inf.future-page").count()).toBe(0);
    expect(await button("Open update settings").count()).toBe(1);
    await button("Details for Future page").click();
    const future = page.getByRole("main", { name: "Future page" });
    await future.getByText(/requires Inf 98.0.0 or later/).waitFor();
    await future.getByText("Update required", { exact: true }).waitFor();
    await future.getByText("Future page description").waitFor();
    expect(await future.getByText("Capabilities").count()).toBe(0);
    await button("Back to plugins").click();
    expect(await toggle(`Disable ${bundled}`).count()).toBe(0);
    await button(`Details for ${id}`).click();
    if (unified) {
      await page.getByText("Interface + Server", { exact: true }).waitFor();
      await page.getByText("Server permissions", { exact: true }).waitFor();
      await page.getByText("db.own, projects.read", { exact: true }).waitFor();
      await page.getByText("Interface permissions", { exact: true }).waitFor();
      await page.getByText("chats.read", { exact: true }).waitFor();
    }
    await button("Install").click();
    const badge = rail.getByText(`${id}@1.0.0`);
    await badge.waitFor();
    await toggle(`Disable ${id}`).click();
    await badge.waitFor({ state: "detached" });
    await toggle(`Enable ${id}`).click();
    await badge.waitFor();
    version = "1.1.0";
    await button("Back to plugins").click();
    await button("Check for updates").click();
    await button("Update to 1.1.0").click();
    await rail.getByText(`${id}@1.1.0`).waitFor();
    await button("Roll back").click();
    await badge.waitFor();
    await button("Details for Lookup").click();
    await button("Install").click();
    await toggle("Disable studio.server").click();
    await toggle("Enable studio.server").click();
    await button("Roll back").click();
    await button("Update").waitFor();
    expect(calls).toEqual([
      {
        peer: "laptop",
        method: "plugins.enable",
        params: { id: builtin.id, enabled: false },
      },
      {
        peer: "laptop",
        method: "views.install",
        params: {
          id,
          ...flags,
          version: "1.0.0",
          digest: digest(releaseText("1.0.0")),
        },
      },
      {
        peer: "laptop",
        method: "views.enable",
        params: { id, enabled: false },
      },
      { peer: "laptop", method: "views.enable", params: { id, enabled: true } },
      {
        peer: "laptop",
        method: "views.install",
        params: { id, version, ...flags, digest: digest(releaseText(version)) },
      },
      {
        peer: "laptop",
        method: "views.rollback",
        params: { id, version: "1.0.0", ...flags },
      },
      {
        peer: "laptop",
        method: "market.install",
        params: { id: plugin.id, version: plugin.version, revision: 7 },
      },
      {
        peer: "laptop",
        method: "market.enable",
        params: { id: plugin.id, enabled: false },
      },
      {
        peer: "laptop",
        method: "market.enable",
        params: { id: plugin.id, enabled: true },
      },
      {
        peer: "laptop",
        method: "market.rollback",
        params: { id: plugin.id, version: "1.0.0" },
      },
    ]);
    await button("Close plugins").click();
    enabled = false;
    revision++;
    await badge.waitFor({ state: "detached" });
    enabled = true;
    revision++;
    await badge.waitFor();
    await button("Devices").click();
    await button("Use desktop").click();
    await badge.waitFor({ state: "detached" });
    await plugins.click();
    await page.getByText("Managing plugins on desktop").waitFor();
    expect(await button("Details for Lookup").count()).toBe(0);
    expect(await button(`Details for ${id}`).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}
