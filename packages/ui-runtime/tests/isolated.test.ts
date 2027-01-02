import { expect, test } from "bun:test";
import { linkSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import config from "../../../apps/desktop/src-tauri/tauri.conf.json";
import { packIsolated } from "../isolated-pack";
import type { Snapshot } from "../src/client";
import { launcher, launcherHash } from "../src/isolated/channel";
import {
  isolatedManifest,
  projectContext,
  projectState,
  readIsolated,
  validParams,
  validSlot,
} from "../src/isolated/policy";
import { documentHash, treeContent } from "../src/isolated/surface";

const id = "sample.private";
const metadata = {
  id,
  version: "1.2.3",
  permissions: ["chats.read"],
  requires: { uiApi: "^1.0.0", slots: ["workbench.pages/v1"] },
};

test("the desktop permits the pinned launcher and document renderer", async () => {
  const source = (
    await Bun.file(join(import.meta.dir, "../src/isolated/document.js")).text()
  ).replaceAll("\r\n", "\n");
  expect(documentHash).toBe(
    `sha256-${new Bun.CryptoHasher("sha256").update(source).digest("base64")}`,
  );
  expect(config.app.security.csp).toContain(documentHash);
  expect(launcherHash).toBe(
    "sha256-" +
      new Bun.CryptoHasher("sha256").update(launcher).digest("base64"),
  );
  const scripts = config.app.security.csp
    .split(";")
    .find((rule) => rule.trim().startsWith("script-src"));
  expect(scripts).toContain(`'${launcherHash}'`);
  expect(scripts).not.toContain("unsafe-inline");
  expect(scripts).not.toContain("unsafe-eval");
});

test("verify the pinned UI, type, metadata and grants independently of a peer", async () => {
  const manifest = isolatedManifest(metadata, id);
  const text = JSON.stringify({ manifest, js: "void 0", css: "" });
  const digest = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  expect(await readIsolated(text, manifest, digest)).toEqual({
    js: "void 0",
    css: "",
  });
  await expect(readIsolated(`${text} `, manifest, digest)).rejects.toThrow();
  await expect(
    readIsolated(text, { ...manifest, permissions: [] }, digest),
  ).rejects.toThrow();
  for (const entry of [
    { ...metadata, id: "inf.chat-list" },
    { ...metadata, icon: "https://raw.githubusercontent.com/test/icon.png" },
    { ...metadata, permissions: ["chats.read", "chats.read"] },
    { ...metadata, permissions: ["files.read"] },
    { ...metadata, permissions: ["rpc:sample.private/run"] },
    {
      ...metadata,
      permissions: ["rpc:inf.conversation/start"],
      unified: true,
      serverPermissions: [],
    },
    { ...metadata, unified: true, serverPermissions: ["provider.run"] },
    { ...metadata, requires: { uiApi: "^1.0.0", slots: ["app.root/v1"] } },
  ])
    expect(() => isolatedManifest(entry, entry.id)).toThrow();
  for (const slot of [
    "ui.page/v1",
    "ui.navigation/v1",
    "app.root/v2",
    "test/v01",
    "_/v1",
    "a/v+2",
  ])
    expect(validSlot(slot)).toBeFalse();
  expect(validParams({ n: 1, key: "named" })).toBeTrue();
  expect(validParams({ token: { value: "nested" } })).toBeFalse();
});

test("project approved fields alone into worker state and callbacks", () => {
  const chat = {
    id: "c",
    title: "Chat",
    workspaceId: "w",
    revision: 0,
    private: "secret",
  };
  const turn = {
    id: "t",
    chatId: "c",
    status: "running",
    providerId: "provider",
    activities: [{ detail: "secret" }],
  };
  const snapshot = {
    identity: { deviceId: "device", networkId: "network", nodeId: "node" },
    chats: [chat],
    turns: [turn],
    projects: [],
    workspaces: [],
    messages: [],
    plugins: [{ name: "secret" }],
  } as unknown as Snapshot;
  const props = {
    chat,
    turn,
    draft: { id: "secret" },
    openChat: () => {},
    insertText: () => {},
    canCompose: true,
    rightPanel: { active: "someone.else", compact: true, show: () => {} },
    bottomPanel: { active: "someone.else", show: () => {} },
    statusBar: { start: () => {}, end: () => {} },
    openRepository: () => {},
  };
  expect(projectContext("workbench.tools/v1", props, new Set(), id)).toEqual({
    rightPanel: { active: undefined, compact: true },
    bottomPanel: { active: undefined },
  });
  expect(
    projectContext(
      "workbench.panel.bottom/v1",
      {
        ...props,
        bottomPanel: { ...props.bottomPanel, active: id },
      },
      new Set(),
      id,
    ).bottomPanel,
  ).toEqual({ active: id });
  const grants = new Set(["chats.read", "turns.read", "composer.insertText"]);
  const state = projectState(snapshot, grants);
  expect(state.identity).toBeUndefined();
  expect(state.chats[0].title).toBe("Chat");
  expect(state.turns[0].status).toBe("running");
  const ctx = projectContext("workbench.tools/v1", props, grants, id);
  expect(ctx.openChat).toBeTrue();
  expect(ctx.insertText).toBeTrue();
  expect(JSON.stringify({ state, ctx })).not.toContain("secret");
});

test("reject malformed and excessively deep guest trees without interpreting markup", () => {
  const node = { tag: "div", props: {}, children: [] as unknown[], id: 1 };
  const render = (data: unknown) => treeContent([data])[0];
  expect(render({ ...node, tag: "script" })).toBeNull();
  expect(render({ ...node, tag: "object" })).toBeNull();
  expect(render({ ...node, tag: "custom-control" })).toBeNull();
  expect(() => render({ ...node, id: "foo" })).toThrow();
  const deep = { ...node };
  deep.children.push(deep);
  expect(() => render(deep)).toThrow();
});

async function fixture(source: string) {
  const home = mkdtempSync(
    join(process.env.BB_THREAD_STORAGE ?? tmpdir(), "inf-sources-"),
  );
  const folder = join(home, "plugin");
  await Bun.write(
    join(folder, "plugin.json"),
    JSON.stringify({ ...metadata, entries: { view: "src/ui.tsx" } }),
  );
  await Bun.write(join(folder, "src/ui.tsx"), source);
  await Bun.write(join(home, "outside.ts"), 'export default "outside"');
  return { folder, home };
}

test("bundle relative modules without executing code, reading project config or including environment values", async () => {
  const { folder } = await fixture(`
    import {defineView} from "@inf.codes/ui-runtime"
    import {title} from "../label"
    throw Error("this is not a build script")
    export default defineView(ui=>ui.slots.add("demo/v1",()=> <p>{title}</p>))
  `);
  await Bun.write(join(folder, "label.ts"), 'export const title = "inside"');
  await Bun.write(join(folder, "bunfig.toml"), 'preload = ["./missing.ts"]');
  await Bun.write(
    join(folder, "package.json"),
    '{"scripts":{"prepare":"exit 1"}}',
  );
  const compiled = JSON.parse(await packIsolated(folder, {}));
  expect(compiled.format).toBe("inf.isolated.v1");
  expect(compiled.js).toContain("inside");
  expect(compiled.js).not.toContain("outside");
  expect(compiled.js).not.toContain(folder);
  expect(compiled.server).toBeUndefined();
});

test("source resolution cannot read the parent, packages, links or arbitrary resources", async () => {
  for (const specifier of [
    "../../outside",
    "node:fs",
    "react-dom",
    "../node_modules/other",
    "./server.json",
    "./link",
    "./hard",
  ]) {
    const { folder, home } = await fixture(
      `export {default} from "${specifier}"`,
    );
    if (specifier === "./link") {
      if (process.platform === "win32") continue;
      symlinkSync(join(home, "outside.ts"), join(folder, "src/link.ts"));
    }
    if (specifier === "./hard")
      linkSync(join(home, "outside.ts"), join(folder, "src/hard.ts"));
    await expect(packIsolated(folder, {})).rejects.toThrow();
  }
});
