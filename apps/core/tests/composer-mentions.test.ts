import { expect, test } from "bun:test";
import { join } from "node:path";
import { cluster, eventually } from "./cluster";
import { newProfile, start } from "./harness";
import {
  answer,
  astra,
  checking,
  control,
  coordinator,
  followup,
  mentionCatalog,
  neon,
  prompt,
  single,
} from "./mention-fixture";

const file = await mentionCatalog();
type Server = ReturnType<typeof start>;

async function scenario(parent: Server, remote?: Server) {
  const { chat } = await parent.open("Weather request");
  const chatId = chat.id;
  const text = prompt + (remote ? " на @Macbook" : "");
  const token = (mention: string) => ({
    mention,
    offset: text.indexOf(mention),
  });
  const [laptop] = await parent.plugin(control, "computers");
  if (remote)
    expect(laptop).toMatchObject({ deviceId: "laptop", online: true });
  const device = remote
    ? {
        id: laptop.deviceId,
        fingerprint: laptop.fingerprint,
        ...token("@Macbook"),
      }
    : undefined;
  const send = {
    chatId,
    providerId: coordinator,
    operationId: "weather",
    text,
  };
  const steps = [
    { ...token("@Neon"), providerId: neon, model: "gemini-neon" },
    { ...token("@Astra"), providerId: astra, model: "gpt-6.3-astra", device },
  ];
  const prepare = () => parent.plugin(control, "prepare", { ...send, steps });
  if (device) {
    await expect(
      parent.plugin(control, "prepare", {
        ...send,
        steps: [
          steps[0],
          { ...steps[1], device: { ...device, fingerprint: "changed" } },
        ],
      }),
    ).rejects.toThrow();
  }
  const { id } = await prepare();
  expect(await prepare()).toEqual({ id });
  const turn = await parent.conversation("send", {
    ...send,
    contextRef: { plugin: control, id },
  });
  expect(turn).not.toHaveProperty("contextRef");
  const history = () => parent.conversation("history", { chatId });
  const overview = () => parent.plugin(control, "overview");
  await parent.waitFor(turn.id, "completed");
  try {
    await eventually(async () => (await history()).at(-1)?.text === answer);
  } catch (e) {
    console.log(
      "history",
      await history(),
      "delivery",
      await overview(),
      "turns",
      (await parent.call("state.snapshot")).turns,
    );
    if (remote)
      console.log("remote", (await remote.call("state.snapshot")).turns);
    throw e;
  }
  const result = await history();
  expect(result[0].text).toBe(text);
  expect(result).toHaveLength(6);
  expect(JSON.stringify(result)).not.toContain(id);
  const local = await parent.call("state.snapshot");
  expect(local.chats).toHaveLength(remote ? 2 : 3);
  expect(local.chats[1]).toMatchObject({
    parentChatId: chatId,
    title: "Weather",
  });
  expect(local.turns[1]).toMatchObject({
    model: "gemini-neon",
    providerId: neon,
    permission: "read-only",
  });
  const destination = remote ? await remote.call("state.snapshot") : local;
  expect(destination.chats.at(-1)).toMatchObject({
    title: "Summary",
    ...(!remote && { parentChatId: chatId }),
  });
  expect(destination.turns[remote ? 0 : 3]).toMatchObject({
    model: "gpt-6.3-astra",
    providerId: astra,
    permission: "read-only",
  });
  if (remote) expect(destination.chats).toHaveLength(1);
  const { deliveries } = await overview();
  expect(deliveries).toHaveLength(4);
  expect(
    new Set(deliveries.map((d: { chainId: string }) => d.chainId)).size,
  ).toBe(1);
  expect(deliveries[0]).toMatchObject({
    final: true,
    text: answer,
    to: chatId,
  });
  expect(deliveries[1]).toMatchObject({
    assignment: true,
    text: "One sentence: Tula. Sunny. 12 °C.",
  });
  await expect(
    parent.plugin(control, "request", {
      chatId,
      arguments: {
        action: "reply",
        task: deliveries[0].taskId,
        message: "Unbound reply",
      },
    }),
  ).rejects.toMatchObject({ code: "not_assigned" });
}
test("a single composer message runs two child chats once and returns the final answer to its parent", async () => {
  const core = start(newProfile(), file);
  try {
    await scenario(core);
  } finally {
    await core.stop();
  }
}, 20000);
test.skipIf(process.platform === "win32")(
  "a computer mention runs just its step on the pinned paired node",
  async () => {
    await cluster(scenario, file);
  },
  30000,
);

function request(chatId: string, text: string, operationId = text) {
  return {
    chatId,
    text,
    providerId: coordinator,
    operationId,
    steps: [
      {
        mention: "@Neon",
        offset: text.indexOf("@Neon"),
        providerId: neon,
        model: "gemini-neon",
      },
    ],
  };
}

test("composer preparation validates permissions and the model catalog before starting any child", async () => {
  const core = start(newProfile(), file);
  try {
    const { chat } = await core.open();
    const req = request(chat.id, "Check @Neon");
    const prepare = (patch: object = {}) =>
      core.plugin(control, "prepare", { ...req, ...patch });
    await expect(
      core.plugin(control, "peer.handle", { params: { action: "open" } }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await expect(
      core.plugin(control, "context", { chatId: chat.id }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await expect(
      prepare({ steps: [{ ...req.steps[0], offset: 1 }] }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    for (const text of ["Check @Neon.txt", "Check @Neon/path", "> Ask @Neon"]) {
      await expect(prepare({ text })).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
    await expect(
      prepare({ steps: [{ ...req.steps[0], model: "unlisted" }] }),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    await expect(
      prepare({
        steps: [{ ...req.steps[0], providerId: "inf.provider-freehand" }],
      }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
    await core.plugin(control, "configure", { limit: 0, expectedRevision: 0 });
    await expect(prepare()).rejects.toMatchObject({ code: "messaging_off" });
    await core.plugin(control, "configure", { limit: 4, expectedRevision: 1 });
    const { id } = await prepare();
    await expect(prepare({ text: req.text + "!" })).rejects.toMatchObject({
      code: "operation_conflict",
    });
    const send = (ticket: string) =>
      core.conversation("send", {
        chatId: chat.id,
        operationId: req.operationId,
        providerId: coordinator,
        text: req.text,
        contextRef: { plugin: control, id: ticket },
      });
    await expect(send("bad/key")).rejects.toThrow();
    await core.call("views.enable", { id: control, enabled: false });
    await expect(send(id)).rejects.toThrow();
    await core.call("views.enable", { id: control, enabled: true });
    const stale = await send(id);
    await eventually(
      async () =>
        (await core.conversation("turn", { turnId: stale.id })).status ===
        "failed",
    );
    expect((await core.call("state.snapshot")).chats).toHaveLength(1);
    expect((await core.plugin(control, "overview")).deliveries).toEqual([]);
  } finally {
    await core.stop();
  }
}, 15000);

test("a stop on the coordinator cancels its own paired worker with no report or follow-up", async () => {
  await cluster(async (desk, mac) => {
    const { chat } = await desk.open();
    const [peer] = await desk.plugin(control, "computers");
    const req = request(chat.id, "Hold @Neon on @Macbook");
    const steps = [
      {
        ...req.steps[0],
        device: {
          id: peer.deviceId,
          fingerprint: peer.fingerprint,
          offset: req.text.indexOf("@Macbook"),
          mention: "@Macbook",
        },
      },
    ];
    const { id } = await desk.plugin(control, "prepare", { ...req, steps });
    const turn = await desk.conversation("send", {
      chatId: chat.id,
      text: req.text,
      operationId: req.operationId,
      providerId: coordinator,
      contextRef: { plugin: control, id },
    });
    await desk.waitFor(turn.id, "completed");
    await eventually(
      async () =>
        (await mac.call("state.snapshot")).turns[0]?.status ===
        "waiting_for_input",
    );
    const [assignment] = (await desk.plugin(control, "overview")).deliveries;
    await desk.plugin(control, "stop", { taskId: assignment.taskId });
    expect((await mac.call("state.snapshot")).turns[0].status).toBe(
      "cancelled",
    );
    expect((await desk.plugin(control, "overview")).deliveries).toMatchObject([
      { stopped: true, status: "stopped" },
    ]);
    expect((await desk.call("state.snapshot")).turns).toHaveLength(1);
  }, file);
}, 20000);

test("a failed worker closes the chain with a safe message and no second assignment under a single-slot limit", async () => {
  const core = start(newProfile(), file);
  try {
    await core.plugin("inf.concurrency-limit", "configure", {
      limit: 1,
      expectedRevision: 0,
    });
    const { chat } = await core.open();
    const req = request(chat.id, "Fail @Neon then @Astra");
    req.steps.push({
      mention: "@Astra",
      offset: req.text.indexOf("@Astra"),
      providerId: astra,
      model: "gpt-6.3-astra",
    });
    const { id } = await core.plugin(control, "prepare", req);
    const turn = await core.conversation("queue", {
      chatId: chat.id,
      text: req.text,
      operationId: req.operationId,
      providerId: coordinator,
      contextRef: { plugin: control, id },
    });
    await core.waitFor(turn.id, "completed");
    const history = () => core.conversation("history", { chatId: chat.id });
    await eventually(
      async () => (await history()).at(-1)?.text === "Delivery failed",
    );
    expect(JSON.stringify(await history())).not.toContain("stderr");
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    expect((await core.plugin(control, "overview")).deliveries).toHaveLength(2);
  } finally {
    await core.stop();
  }
}, 15000);

test("a full-name status question in the same model keeps the worker and receives its result exactly once", async () => {
  const core = start(newProfile(), file);
  try {
    const { chat } = await core.open();
    const chatId = chat.id;
    const history = () => core.conversation("history", { chatId });
    const send = async (text: string) => {
      const args = {
        chatId,
        text,
        providerId: astra,
        model: "gpt-6.3-astra",
        operationId: crypto.randomUUID(),
      };
      const { id } = await core.plugin(control, "prepare", {
        ...args,
        steps: [
          {
            mention: "@GPT-6.3-Astra",
            offset: text.indexOf("@"),
            providerId: astra,
            model: args.model,
          },
        ],
      });
      const turn = await core.conversation("send", {
        ...args,
        contextRef: { plugin: control, id },
      });
      await core.waitFor(turn.id, "completed");
    };
    await send(single);
    const worker = (await core.call("state.snapshot")).turns[1];
    const pending = await core.waitFor(worker.id, "waiting_for_input");
    await send(followup);
    expect((await history()).at(-1).text).toBe(checking);
    await core.call("turns.respond", {
      turnId: worker.id,
      interactionId: pending.interactionId,
      answer: "Yes",
    });
    await core.waitFor(worker.id, "completed");
    await eventually(async () => (await history()).at(-1).text === answer);
    await eventually(
      async () =>
        (await core.plugin(control, "overview")).deliveries[0].status ===
        "completed",
    );
    expect(
      (await history()).filter((m: { text: string }) => m.text === answer),
    ).toHaveLength(1);
    await send(followup);
    expect((await history()).at(-1).text).toBe(answer);
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    expect((await core.plugin(control, "overview")).deliveries).toHaveLength(2);
  } finally {
    await core.stop();
  }
}, 20000);

for (const reason of ["another request", "revoking messaging"] as const) {
  test(reason +
    " stops waiting for an old assignment without a stray reply", async () => {
    const core = start(newProfile(), file);
    try {
      const { chat } = await core.open();
      const { steps, ...args } = request(chat.id, "Hold @Neon");
      const { id } = await core.plugin(control, "prepare", { ...args, steps });
      const turn = await core.conversation("send", {
        ...args,
        contextRef: { plugin: control, id },
      });
      await core.waitFor(turn.id, "completed");
      const worker = (await core.call("state.snapshot")).turns[1];
      await core.waitFor(worker.id, "waiting_for_input");
      if (reason === "another request") {
        const ordinary = await core.conversation("send", {
          chatId: chat.id,
          providerId: coordinator,
          text: "Another request",
          operationId: "unrelated",
        });
        await core.waitFor(ordinary.id, "completed");
      } else
        await core.plugin(control, "configure", {
          limit: 0,
          expectedRevision: 0,
        });
      await eventually(
        async () =>
          (await core.conversation("turn", { turnId: worker.id })).status ===
          "cancelled",
      );
      expect((await core.plugin(control, "overview")).deliveries).toMatchObject(
        [{ status: "stopped" }],
      );
      expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    } finally {
      await core.stop();
    }
  }, 15000);
}

test("upgrading an existing Inf Control database keeps its quota and enables delegation", async () => {
  const profile = newProfile();
  const packages = await Bun.file(file).json();
  const entry = packages.find(
    ({ manifest }: { manifest: { id: string } }) => manifest.id === control,
  );
  entry.manifest.migrations = entry.manifest.migrations.slice(0, 1);
  entry.source = `export default function(method){
    if(method === "configure")
      return JSON.parse(__infCall("db.run",JSON.stringify({sql:"UPDATE policy SET quota=4,revision=1",params:[]}))).value;
  }`;
  const previous = join(newProfile(), "previous.json");
  await Bun.write(previous, JSON.stringify(packages));
  const old = start(profile, previous);
  try {
    expect((await old.plugin(control, "configure")).changes).toBe(1);
  } finally {
    await old.stop();
  }
  const current = start(profile, file);
  try {
    expect(await current.plugin(control, "overview")).toMatchObject({
      limit: 4,
      revision: 1,
    });
    await scenario(current);
  } finally {
    await current.stop();
  }
}, 20000);
