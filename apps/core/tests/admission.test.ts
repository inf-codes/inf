import { expect, test } from "bun:test";
import { join } from "node:path";
import { catalog, newProfile, start } from "./harness";

const id = "fixture.admission";
const providerId = "inf.provider-test";
const file = join(newProfile(), "admission.json");
const entries = (await Bun.file(catalog).json()).filter(
  ({ manifest }: { manifest: { id: string } }) =>
    ["inf.projects", "inf.conversation", providerId].includes(manifest.id),
);
// Use a different method name and storage backend than Concurrency Limit.
// The count and node are host inputs. A policy can't mutate them or re-enter Core.
entries.push({
  manifest: {
    id,
    version: "1.0.0",
    optional: true,
    entries: { server: "server.js" },
    permissions: ["turns.admit", "turns.write", "values.own"],
    methods: ["decide", "configure"],
    admission: { method: "decide" },
  },
  source: `export default function(method, p) {
    const call = (op, params) => JSON.parse(__infCall(op, JSON.stringify(params)));
    const ref = {scope:"profile", key:"limit"};
    if (method === "configure")
      return call("values.set", {...ref, value:p.limit}).value;
    if (method !== "decide" || p.running !== p.overallRunning ||
        !p.nodeId || !(p.availableParallelism > 0) || Object.keys(p).length !== 4)
      throw Error("Unexpected admission context");
    for (const [op, args] of [["turns.start", {}], ["values.set", {...ref,value:99}]])
      if (call(op, args).error?.code !== "permission_denied") throw Error("Unsafe callback");
    const limit = call("values.get", ref).value?.value ?? 1;
    return {allow:limit < 0 || p.running < limit, limit, overallLimit:null};
  }`,
});
await Bun.write(file, JSON.stringify(entries));

function request(chatId: string, text = "/wait") {
  return { chatId, providerId, text, operationId: crypto.randomUUID() };
}

test("global admission keeps FIFO across chats through completion, failure and cancellation", async () => {
  const core = start(newProfile(), file);
  try {
    const a = (await core.open()).chat.id;
    const b = (await core.open()).chat.id;
    const c = (await core.open()).chat.id;
    const send = (input: object) => core.conversation("send", input);
    const first = await send(request(a, "/ask"));
    const waiting = await core.waitFor(first.id, "waiting_for_input");
    const pending = request(b);
    const second = await send(pending);
    expect(second).toMatchObject({ status: "queued", chatId: b, providerId });
    expect(await send(pending)).toEqual(second);
    expect(await core.conversation("turn", { turnId: second.id })).toEqual(
      second,
    );
    expect(await core.conversation("history", { chatId: b })).toEqual([]);
    const third = await core.conversation("queue", request(a, "/fail"));
    const fourth = await send(request(c, "last"));
    await core.call("turns.respond", {
      turnId: first.id,
      interactionId: waiting.interactionId,
      answer: "continue",
    });
    await core.waitFor(second.id, "running");
    expect(await core.conversation("queued", { chatId: a })).toHaveLength(1);
    expect(await core.conversation("queued", { chatId: c })).toHaveLength(1);
    await core.call("turns.cancel", { turnId: second.id });
    await core.waitFor(third.id, "failed");
    await core.waitFor(fourth.id, "completed");
    const starts = (await core.call("events.list", { after: 0 }))
      .filter((e: { kind: string }) => e.kind === "turn.started")
      .map((e: { data: { id: string } }) => e.data.id);
    expect(starts).toEqual([first.id, second.id, third.id, fourth.id]);
  } finally {
    await core.stop();
  }
});

test("cancel and dequeue keep receipts without replay or message history across restart", async () => {
  const profile = newProfile();
  let core = start(profile, file);
  try {
    const a = (await core.open()).chat.id;
    const b = (await core.open()).chat.id;
    const c = (await core.open()).chat.id;
    const send = (input: object) => core.conversation("send", input);
    const first = await send(request(a));
    const input = request(b);
    const next = await send(input);
    const dropped = request(b, "removed");
    const other = await core.conversation("queue", dropped);
    await core.conversation("dequeue", { chatId: b, id: other.id });
    const cancel = () => core.call("turns.cancel", { turnId: next.id });
    expect((await cancel()).status).toBe("cancelled");
    expect((await cancel()).status).toBe("cancelled");
    await expect(send({ ...input, text: "changed" })).rejects.toMatchObject({
      code: "operation_conflict",
    });
    const unsent = request(c, "explicit retry only");
    const pending = await send(unsent);
    await core.stop();
    core = start(profile, file);
    expect((await send(input)).status).toBe("cancelled");
    expect((await send(dropped)).status).toBe("cancelled");
    expect(await core.conversation("history", { chatId: b })).toEqual([]);
    expect(await send(unsent)).toMatchObject({
      id: pending.id,
      status: "interrupted",
    });
    const snapshot = await core.call("state.snapshot");
    expect(snapshot.turns.map((t: { id: string }) => t.id)).toEqual([
      first.id,
      pending.id,
    ]);
    const retry = await core.conversation("retry", {
      turnId: pending.id,
      operationId: "retry",
    });
    await core.waitFor(retry.id, "completed");
  } finally {
    await core.stop();
  }
});

test("only Core invokes admission, policy edits and disablement wake the queue", async () => {
  const core = start(newProfile(), file);
  try {
    const a = (await core.open()).chat.id;
    const b = (await core.open()).chat.id;
    const c = (await core.open()).chat.id;
    const configure = (limit: number) =>
      core.plugin(id, "configure", { limit });
    const send = (chat: string) => core.conversation("send", request(chat));
    await expect(core.plugin(id, "decide")).rejects.toMatchObject({
      code: "permission_denied",
    });
    await configure(-1);
    await expect(send(a)).rejects.toMatchObject({ code: "invalid_admission" });
    await configure(1);
    await send(a);
    const second = await send(b);
    expect(second.status).toBe("queued");
    await configure(2);
    await core.waitFor(second.id, "running");
    await configure(1);
    const third = await send(c);
    expect(third.status).toBe("queued");
    await core.call("plugins.enable", { id, enabled: false });
    await core.waitFor(third.id, "running");
    const snapshot = await core.call("state.snapshot");
    expect(
      snapshot.turns.every((t: { status: string }) => t.status === "running"),
    ).toBe(true);
    expect(snapshot.turns).toHaveLength(3);
  } finally {
    await core.stop();
  }
});

test("stopping one chat pauses its follow-ups and releases capacity to other chats", async () => {
  const core = start(newProfile(), file);
  try {
    const a = (await core.open()).chat.id;
    const b = (await core.open()).chat.id;
    const first = await core.conversation("send", request(a));
    const later = await core.conversation("queue", request(a, "later"));
    const next = await core.conversation("send", request(b));
    await core.call("turns.cancel", { turnId: first.id });
    await core.waitFor(next.id, "running");
    expect(await core.conversation("queued", { chatId: a })).toMatchObject([
      { id: later.id },
    ]);
    const resume = await core.conversation("send", request(a, "resume"));
    expect(resume.status).toBe("queued");
    await core.call("turns.cancel", { turnId: next.id });
    await core.waitFor(later.id, "completed");
    const result = await core.call("state.snapshot");
    expect(
      result.turns
        .filter((t: { chatId: string }) => t.chatId === a)
        .map((t: { id: string }) => t.id),
    ).toEqual([first.id, resume.id, later.id]);
  } finally {
    await core.stop();
  }
});
