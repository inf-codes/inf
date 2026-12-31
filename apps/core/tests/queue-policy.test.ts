import { expect, test } from "bun:test";
import { join } from "node:path";
import { catalog, newProfile, start } from "./harness";

const providerId = "inf.provider-test";
const fixture = "fixture.scheduler";
type Policy = "production" | "stack" | "unsafe" | "broken" | "unknown-id";

// Keep the binary, provider and conversation RPCs identical. Only the trusted
// catalog's private scheduling hook changes between runs.
async function open(policy: Policy) {
  const entries = (await Bun.file(catalog).json()).filter(
    ({ manifest }: { manifest: { id: string } }) =>
      ["inf.projects", "inf.conversation", providerId].includes(manifest.id),
  );
  if (policy !== "production") {
    const owner = entries.find(
      ({ manifest }: { manifest: { id: string } }) =>
        manifest.id === "inf.conversation",
    ).manifest;
    const { method } = owner.queuePolicy;
    delete owner.queuePolicy;
    owner.methods = owner.methods.filter((m: string) => m !== method);
    owner.permissions = owner.permissions.filter(
      (p: string) => p !== "turns.schedule",
    );
    const source = new Bun.Transpiler({ loader: "ts" }).transformSync(`
      const policy: string = ${JSON.stringify(policy)};
      export default function decide(method: string, p: Record<string, any>) {
        if (method !== "choose") throw Error("Unexpected method");
        switch (p.event) {
          case "submit":
            if (policy === "unsafe" || (!p.active && p.capacity)) return {action:"start"};
            return {action:p.pending >= 2 ? "full" : "enqueue"};
          case "settled":
            if (policy === "broken") return {action:"bogus"};
            return {action:p.status === "cancelled" ? "resume" : "pause"};
          case "select":
            if (policy === "unknown-id") return {id:"unknown"};
            return {id:p.candidates[p.candidates.length - 1].id};
          default: throw Error("Unexpected event");
        }
      }`);
    entries.push({
      manifest: {
        id: fixture,
        version: "1.0.0",
        entries: { server: "server.js" },
        permissions: ["turns.schedule"],
        methods: ["choose"],
        queuePolicy: { method: "choose" },
      },
      source,
    });
  }
  const profile = newProfile();
  const file = join(profile, "catalog.json");
  await Bun.write(file, JSON.stringify(entries));
  return start(profile, file);
}

function request(chatId: string, text = "/wait") {
  return { chatId, providerId, text, operationId: crypto.randomUUID() };
}

for (const policy of ["production", "stack"] as const) {
  test(`queue limits, order and cancellation come from the ${policy} policy`, async () => {
    const core = await open(policy);
    try {
      const chatId = (await core.open()).chat.id;
      const production = policy === "production";
      await expect(
        production
          ? core.conversation("schedule", { event: "select", candidates: [] })
          : core.plugin(fixture, "choose", { event: "select", candidates: [] }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      const first = await core.conversation("send", request(chatId));
      const queue = () => core.conversation("queue", request(chatId));
      const oldest = await queue();
      const newest = await queue();
      if (production) {
        const third = await queue();
        expect(third.status).toBe("queued");
        await core.conversation("dequeue", { chatId, id: third.id });
      } else {
        await expect(queue()).rejects.toMatchObject({ code: "queue_full" });
      }
      await core.call("turns.cancel", { turnId: first.id });
      if (production) {
        expect(await core.conversation("queued", { chatId })).toMatchObject([
          { id: oldest.id, paused: true },
          { id: newest.id, paused: true },
        ]);
        const resume = await core.conversation(
          "send",
          request(chatId, "resume"),
        );
        await core.waitFor(resume.id, "completed");
      }
      await core.waitFor(production ? oldest.id : newest.id, "running");
      expect(await core.conversation("queued", { chatId })).toMatchObject([
        { id: production ? newest.id : oldest.id, paused: false },
      ]);
    } finally {
      await core.stop();
    }
  });
}

test("a policy cannot authorize a second active turn in the same chat", async () => {
  const core = await open("unsafe");
  try {
    const chatId = (await core.open()).chat.id;
    const first = await core.conversation("send", request(chatId));
    await expect(core.conversation("queue", request(chatId))).rejects.toThrow();
    expect((await core.call("state.snapshot")).turns).toMatchObject([
      { id: first.id, status: "running" },
    ]);
    expect(await core.conversation("queued", { chatId })).toEqual([]);
  } finally {
    await core.stop();
  }
});

for (const policy of ["broken", "unknown-id"] as const) {
  test(`a ${policy} decision cannot undo cancellation or dispatch a fallback`, async () => {
    const core = await open(policy);
    try {
      const chatId = (await core.open()).chat.id;
      const first = await core.conversation("send", request(chatId));
      const pending = await core.conversation("queue", request(chatId));
      const result = await core.call("turns.cancel", { turnId: first.id });
      expect(result.status).toBe("cancelled");
      expect((await core.call("state.snapshot")).turns).toMatchObject([
        { id: first.id, status: "cancelled" },
      ]);
      const queued = await core.conversation("queued", { chatId });
      expect(queued).toMatchObject([{ id: pending.id }]);
      if (policy === "broken") expect(queued[0].paused).toBe(true);
    } finally {
      await core.stop();
    }
  });
}
