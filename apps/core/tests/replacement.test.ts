import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, executable, newProfile, root, start } from "./harness";

const id = "inf.projects";

// Independent implementation. The fixture imports only the public SDK and keeps
// the four exported methods. Its policy routes untitled chats to an inbox.
const replacement = `
import { definePlugin, text, type Input } from "@inf.codes/plugin-sdk/server";

function option(input: Input, key: string): string | undefined {
  return input[key] === undefined ? undefined : text(input, key);
}

export default definePlugin(({ projects, workspaces, chats, rpc }) => {
  const create = (p: Input) => projects.create({ path: text(p, "path"), name: option(p, "name") });
  const attach = (p: Input) => workspaces.attach({ path: text(p, "path"), projectId: text(p, "projectId") });
  const chat = (p: Input) => chats.create({
    workspaceId: text(p, "workspaceId"),
    title: option(p, "title") ?? "Inbox",
  });
  rpc.handle("create", create);
  rpc.handle("attach", attach);
  rpc.handle("chat", chat);
  rpc.handle("open", async (p) => {
    const title = option(p, "title");
    const project = p.scratch===true?await projects.scratch({name:"Personal"}):await create(p);
    const workspace = await attach({ path: p.scratch===true?project.path:p.path, projectId: project.id });
    const first = await chat({ workspaceId: workspace.id, title: title ?? project.name + " / Inbox" });
    return { project, workspace, chat: first };
  });
});
`;

async function coreHash() {
  const binary = await Bun.file(executable).arrayBuffer();
  return new Bun.CryptoHasher("sha256").update(binary).digest("hex");
}

async function replacementCatalog() {
  const dir = newProfile();
  const packages = await Bun.file(catalog).json();
  const current = packages.find(
    (entry: { manifest: { id: string } }) => entry.manifest.id === id,
  );
  const manifest = {
    ...current.manifest,
    version: "0.2.0",
    entries: { server: "replacement.ts" },
  };
  await Bun.write(join(dir, "plugin.json"), JSON.stringify(manifest));
  await Bun.write(join(dir, "replacement.ts"), replacement);
  expect(await buildPlugin(dir)).toBe(id);
  const compiled = await Bun.file(join(dir, "dist/plugin.json")).json();
  const source = await Bun.file(join(dir, "dist/server.js")).text();
  expect(compiled).toEqual({ ...current.manifest, version: manifest.version });
  expect(source).not.toBe(current.source);
  current.manifest = compiled;
  current.source = source;
  const file = join(dir, "catalog.json");
  await Bun.write(file, JSON.stringify(packages));
  return file;
}

async function exercise(core: ReturnType<typeof start>) {
  const project = await core.plugin(id, "create", { path: root });
  const workspace = await core.plugin(id, "attach", {
    path: root,
    projectId: project.id,
  });
  const chat = await core.plugin(id, "chat", {
    workspaceId: workspace.id,
    title: "Manual",
  });
  expect(chat).toMatchObject({ workspaceId: workspace.id, title: "Manual" });
  expect(await core.open("Named")).toMatchObject({
    project,
    workspace,
    chat: { workspaceId: workspace.id, title: "Named" },
  });
  await expect(
    core.plugin(id, "open", { path: root, title: 42 }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  return core.plugin(id, "open", { path: root });
}

async function seed() {
  const original = start();
  try {
    const { project, workspace, chat } = await exercise(original);
    expect(chat.title).toBe(project.name);
    const turn = await original.conversation("send", {
      chatId: chat.id,
      text: "preserve this",
      providerId: "inf.provider-test",
      operationId: "before-update",
    });
    await original.waitFor(turn.id, "completed");
    const before = await original.call("state.snapshot");
    return { profile: original.profile, before, project, workspace, chat };
  } finally {
    await original.stop();
  }
}

test("replacing TypeScript changes chat defaults on the same Core and keeps existing data", async () => {
  const hash = await coreHash();
  const { profile, before, project, workspace, chat } = await seed();
  const updatedCatalog = await replacementCatalog();
  expect(await coreHash()).toBe(hash);
  const updated = start(profile, updatedCatalog);
  try {
    const after = await updated.call("state.snapshot");
    expect(after).toEqual({
      ...before,
      plugins: before.plugins.map((p: { id: string }) =>
        p.id === id ? { ...p, version: "0.2.0" } : p,
      ),
    });
    const opened = await exercise(updated);
    expect(opened).toMatchObject({
      project,
      workspace,
      chat: { title: `${project.name} / Inbox` },
    });
    expect((await updated.conversation("get", { chatId: chat.id })).title).toBe(
      project.name,
    );
  } finally {
    await updated.stop();
  }
  expect(await coreHash()).toBe(hash);
});
