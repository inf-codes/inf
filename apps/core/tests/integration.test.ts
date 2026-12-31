import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { catalog, executable, newProfile, root, start } from "./harness";

const providerId = "inf.provider-test";
const active = new Set<ReturnType<typeof start>>();
function launch(profile?: string, file?: string) {
  const core = start(profile, file);
  active.add(core);
  return core;
}
afterEach(async () => {
  for (const core of active) await core.stop();
  active.clear();
});

function send(chatId: string, text: string) {
  return { chatId, providerId, text, operationId: crypto.randomUUID() };
}
function error(code: string) {
  return expect.objectContaining({ code });
}

test("TS composes entities, enforces Git identity and rejects stale revisions", async () => {
  const core = launch();
  const { project, workspace, chat } = await core.open("Start");
  const other = await core.open("Another");
  expect(other.project).toEqual(project);
  expect(other.workspace).toEqual(workspace);
  expect(other.chat.id).not.toBe(chat.id);
  const state = await core.call("state.snapshot");
  expect(state.projects.length).toBe(1);
  expect(workspace.nodeId).toBe(state.identity.nodeId);
  expect(
    await core.conversation("list", { workspaceId: workspace.id }),
  ).toEqual([chat, other.chat]);
  const rename = { chatId: chat.id, title: "Новый чат", expectedRevision: 1 };
  expect(await core.conversation("rename", rename)).toMatchObject({
    title: rename.title,
    revision: 2,
  });
  await expect(core.conversation("rename", rename)).rejects.toEqual(
    error("revision_conflict"),
  );
  await expect(
    core.plugin("inf.projects", "create", { path: core.profile }),
  ).rejects.toEqual(error("invalid_repository"));
  const otherRepo = join(core.profile, "second");
  expect(Bun.spawnSync(["git", "init", "--quiet", otherRepo]).exitCode).toBe(0);
  await expect(
    core.plugin("inf.projects", "attach", {
      projectId: project.id,
      path: otherRepo,
    }),
  ).rejects.toEqual(error("repository_mismatch"));
  const events = await core.call("events.list", { after: state.cursor });
  expect(events).toEqual([
    {
      seq: state.cursor + 1,
      kind: "chat.renamed",
      data: { ...chat, title: rename.title, revision: 2 },
    },
  ]);
});

test("JS provider streams, TS policy reads a stored preference and deduplicates sends", async () => {
  const core = launch();
  const { chat } = await core.open();
  const chatId = chat.id;
  const input = { chatId, text: "Привет 👋", operationId: "once" };
  await expect(core.conversation("send", input)).rejects.toEqual(
    error("invalid_params"),
  );
  await core.conversation("setProvider", { chatId, providerId });
  const turn = await core.conversation("send", input);
  await core.waitFor(turn.id, "completed");
  expect((await core.conversation("send", input)).id).toBe(turn.id);
  await expect(
    core.conversation("send", { ...input, text: "changed" }),
  ).rejects.toEqual(error("operation_conflict"));
  const history = await core.conversation("history", { chatId });
  expect(history.map((m: { text: string }) => m.text)).toEqual([
    input.text,
    `Echo: ${input.text}`,
  ]);
  expect(
    (await core.call("events.list", { after: 0 })).map(
      (e: { kind: string }) => e.kind,
    ),
  ).toContain("message.delta");
  const failed = await core.conversation("send", send(chatId, "/fail"));
  expect((await core.waitFor(failed.id, "failed")).error).toContain(
    "provider_failed",
  );
  await expect(
    core.conversation("send", {
      ...send(chatId, "unknown"),
      providerId: "absent",
    }),
  ).rejects.toEqual(error("provider_unavailable"));
});

test("interactions accept exactly one answer and cancellation closes the turn", async () => {
  const core = launch();
  const { chat } = await core.open();
  const turn = await core.conversation("send", send(chat.id, "/ask Continue?"));
  const waiting = await core.waitFor(turn.id, "waiting_for_input");
  expect(waiting.question).toBe("Continue?");
  const answer = {
    turnId: turn.id,
    interactionId: waiting.interactionId,
    answer: "Yes",
  };
  await expect(
    core.call("turns.respond", { ...answer, interactionId: "old" }),
  ).rejects.toEqual(error("stale_interaction"));
  await core.call("turns.respond", answer);
  await expect(core.conversation("respond", answer)).rejects.toEqual(
    error("stale_interaction"),
  );
  await core.waitFor(turn.id, "completed");
  expect((await core.call("state.snapshot")).messages.at(-1).text).toBe(
    "Echo: Yes",
  );
  const pending = await core.conversation("send", send(chat.id, "/wait"));
  await expect(
    core.conversation("send", send(chat.id, "another")),
  ).rejects.toEqual(error("chat_busy"));
  expect((await core.call("turns.cancel", { turnId: pending.id })).status).toBe(
    "cancelled",
  );
  expect(
    (await core.conversation("cancel", { turnId: pending.id })).status,
  ).toBe("cancelled");
  expect(
    (await core.call("events.list", { after: 0 })).filter(
      (e: { kind: string }) => e.kind === "turn.cancelled",
    ),
  ).toHaveLength(1);
});

test("a killed process leaves history, identity and operation IDs intact", async () => {
  const core = launch();
  const { chat } = await core.open();
  const input = send(chat.id, "/ask Never replay");
  const turn = await core.conversation("send", input);
  await core.waitFor(turn.id, "waiting_for_input");
  const state = await core.call("state.snapshot");
  const second = Bun.spawnSync(
    [executable, "--profile", core.profile, "--plugins", catalog],
    { stdin: "ignore" },
  );
  expect(second.exitCode).not.toBe(0);
  expect(second.stderr.toString()).toContain("profile_busy");
  core.proc.kill("SIGKILL");
  await core.proc.exited;
  const recovered = launch(core.profile);
  const current = await recovered.call("state.snapshot");
  expect(current.identity).toEqual(state.identity);
  expect(current.messages).toEqual(state.messages);
  expect(current.turns[0]).toMatchObject({
    id: turn.id,
    status: "interrupted",
    interactionId: null,
  });
  expect((await recovered.conversation("send", input)).status).toBe(
    "interrupted",
  );
  expect((await recovered.call("state.snapshot")).turns.length).toBe(1);
  expect(
    (await recovered.call("events.list", { after: state.cursor }))[0].kind,
  ).toBe("turn.interrupted");
});

test("plugin SQLite, revisioned values and named RPC survive a restart", async () => {
  const core = launch();
  const { workspace } = await core.open();
  const note = await core.plugin("inf.notes", "add", { text: "From a note" });
  const pinned = await core.plugin("inf.notes", "pin", {
    id: note.id,
    expectedRevision: 0,
  });
  expect(pinned).toEqual({ value: note.id, revision: 1 });
  await expect(
    core.plugin("inf.notes", "pin", { id: note.id, expectedRevision: 0 }),
  ).rejects.toEqual(error("revision_conflict"));
  await core.stop();
  const reopened = launch(core.profile);
  expect(await reopened.plugin("inf.notes", "pinned")).toEqual(pinned);
  expect(await reopened.plugin("inf.notes", "list")).toEqual([note]);
  const converted = await reopened.plugin("inf.notes", "chat", {
    id: note.id,
    workspaceId: workspace.id,
  });
  expect(converted.title).toBe(note.text);
  expect(
    (await reopened.conversation("get", { chatId: converted.id })).title,
  ).toBe(note.text);
});

test("manifest rights are enforced in the host, including nested RPC and exports", async () => {
  const profile = newProfile();
  const file = join(profile, "registry.json");
  const packages = await Bun.file(catalog).json();
  const notes = packages.find(
    (p: { manifest: { id: string } }) => p.manifest.id === "inf.notes",
  );
  notes.manifest.permissions = ["db.own", "rpc:inf.notes/chat"];
  await Bun.write(file, JSON.stringify(packages));
  const core = launch(profile, file);
  const note = await core.plugin("inf.notes", "add", { text: "Restricted" });
  await expect(core.plugin("inf.notes", "pinned")).rejects.toEqual(
    error("permission_denied"),
  );
  await expect(
    core.plugin("inf.notes", "chat", { id: note.id, workspaceId: "x" }),
  ).rejects.toEqual(error("permission_denied"));
  await expect(core.plugin(providerId, "provider.run")).rejects.toEqual(
    error("permission_denied"),
  );
  await expect(core.call("plugins.grant")).rejects.toEqual(
    error("method_not_found"),
  );
  await expect(core.plugin("inf.notes", "private")).rejects.toEqual(
    error("method_not_found"),
  );
  await core.stop();
  notes.source = notes.source.replaceAll('"inf.projects"', '"inf.notes"');
  await Bun.write(file, JSON.stringify(packages));
  const loop = launch(profile, file);
  await expect(
    loop.plugin("inf.notes", "chat", { id: note.id, workspaceId: "x" }),
  ).rejects.toEqual(error("rpc_cycle"));
  await loop.stop();
  notes.manifest.permissions.push("unknown.right");
  await Bun.write(file, JSON.stringify(packages));
  const bad = Bun.spawnSync(
    [executable, "--profile", profile, "--plugins", file],
    { stdin: "ignore" },
  );
  expect(bad.exitCode).not.toBe(0);
  expect(bad.stderr.toString()).toContain("unsupported_permission");
});

test.skipIf(process.platform === "win32")(
  "CLI talks to the same live Core as stdio",
  async () => {
    const core = launch();
    await core.call("state.snapshot");
    const cli = Bun.spawn(
      [
        "bun",
        join(root, "apps/cli/index.ts"),
        "--profile",
        core.profile,
        "plugin",
        "inf.projects",
        "open",
        "--path",
        root,
        "--title",
        "CLI",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(await cli.exited).toBe(0);
    const { chat } = await new Response(cli.stdout).json();
    expect(chat.title).toBe("CLI");
    expect((await core.call("state.snapshot")).chats[0]).toEqual(chat);
  },
);
