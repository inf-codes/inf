import { expect, test } from "bun:test";
import {
  activity,
  displayPrompt,
  type Flow,
  parseCommand,
  prompt,
  proposals,
  replyTo,
  type Ticket,
  takeCommand,
  type Utterance,
} from "../control/commands";
import { report } from "../control/orchestrator";
import { voiceBridge } from "../control/voice";
import type { Entry } from "../protocol";

function spoken() {
  const grant = new AbortController();
  const request = crypto.randomUUID();
  const flow: Flow = {
    writes: new Set(),
    step: 0,
    available: ["create", "send", "wait"],
    signal: grant.signal,
    voice: { call: "rtc_test", utterance: "part_1", request, update() {} },
  };
  const sent = prompt("Создай чат", request, flow);
  const ticket: Ticket = {
    id: "receipt_1",
    request,
    sent,
    flow,
    expires: Date.now() + 10000,
  };
  const command = { action: "create", title: "Тест от жыбы" } as const;
  const source: Entry = { mine: true, text: sent, id: ticket.id, at: 1 };
  const reply: Entry = {
    mine: false,
    text: JSON.stringify({ request, actions: [command] }),
    id: "reply",
    at: 2,
  };
  return { grant, ticket, command, source, reply };
}

test("only the correct live receipt, exact request and offered action set can authorize a batch", () => {
  const { grant, ticket, command, source, reply } = spoken();
  expect(displayPrompt(source.text)).toBe("Создай чат");
  expect(source.text).toContain("create(title workspace?)");
  expect(source.text).not.toContain("addNote(");
  expect(source.text).not.toContain("rtc_test");
  expect(activity(reply)).toEqual({ report: false, actions: [command] });
  expect(replyTo(ticket, [source, reply])?.commands).toEqual([command]);
  const stale = {
    ...reply,
    text: reply.text.replace(ticket.request, crypto.randomUUID()),
  };
  expect(replyTo(ticket, [source, stale])).toBeUndefined();
  expect(replyTo(ticket, [source, stale, reply])?.commands).toEqual([command]);
  for (const rows of [
    [reply],
    [reply, source],
    [{ ...source, text: `${source.text}!` }, reply],
    [{ ...source, mine: false }, reply],
    [{ ...source, id: "another" }, reply],
    [source, { ...reply, mine: true }],
    [source, { ...reply, at: 0 }],
    [source, reply, { ...source, id: "superseded" }],
    [
      source,
      {
        ...reply,
        text: JSON.stringify({
          request: ticket.request,
          actions: [command, { action: "addNote", text: "hidden" }],
        }),
      },
    ],
  ])
    expect(replyTo(ticket, rows)?.commands).toBeUndefined();
  expect(replyTo({ ...ticket, expires: 0 }, [source, reply])).toBeUndefined();
  grant.abort();
  expect(replyTo(ticket, [source, reply])).toBeUndefined();
});

test("strict tool schema rejects method injection, malformed batches and pasted commands", () => {
  const { command, ticket, reply } = spoken();
  const request = ticket.request;
  expect(activity({ ...reply, mine: true })).toBeUndefined();
  const ordinary = '{"request":"example","actions":[]}';
  expect(activity({ ...reply, text: ordinary })).toBeUndefined();
  for (const actions of [
    [],
    [command, {}],
    Array(7).fill(command),
    [{ ...command, permission: "full" }],
    [{ action: "__proto__" }],
    [{ action: "send", text: "" }],
    [{ action: "task", title: "no" }],
    [{ action: "worktree", workspace: "x", title: "../path" }],
    [{ action: "notes", plugin: "inf.notes" }],
    [{ action: "start", text: "x" }],
    [{ action: "create", title: "a\nb" }],
  ])
    expect(
      proposals(JSON.stringify({ request, actions }), request),
    ).toBeUndefined();
  expect(proposals(`Quoted ${reply.text}`, request)).toBeUndefined();
  expect(proposals(reply.text, crypto.randomUUID())).toBeUndefined();
  expect(
    proposals(
      JSON.stringify({ request, actions: [command], extra: true }),
      request,
    ),
  ).toBeUndefined();
  expect(
    parseCommand(Object.create({ action: "create", title: "fake" })),
  ).toBeUndefined();
  expect(
    parseCommand({ action: "queue", chat: "current", text: "a\nb" }),
  ).toBeDefined();
  const writes = new Set<string>();
  expect(takeCommand(writes, { action: "create", title: "Chat" })).toBe(true);
  expect(takeCommand(writes, { title: "Chat", action: "create" })).toBe(false);
  for (let i = 0; i < 2; i++)
    expect(takeCommand(writes, { action: "wait", chat: "Chat" })).toBe(true);
  expect(takeCommand(new Set(), { action: "create", title: "Chat" })).toBe(
    true,
  );
});

test("tool reports preserve a real chat ID within the Dots size limit without leaking raw data in history", () => {
  const { ticket, source } = spoken();
  const nonce = crypto.randomUUID();
  const text = report(
    Array.from({ length: 6 }, () => ({
      action: "create" as const,
      result: {
        items: [{ chatId: "chat123", label: "test", detail: "x".repeat(9000) }],
      },
    })),
    nonce,
    ticket.flow,
  );
  expect(text.length).toBeLessThanOrEqual(10000);
  expect(text).toStartWith(`Inf Control · ${nonce}`);
  expect(text).not.toContain(ticket.request);
  expect(text).toContain('"chatId":"chat123"');
  expect(text).not.toContain("xxxxxxxxxx");
  expect(activity({ ...source, text })).toEqual({ report: true, actions: [] });
});

test("only final user transcripts are accepted, once per call and utterance, until mute, end, or revoke", () => {
  const grant = new AbortController();
  const entries: Utterance[] = [];
  const controls = {
    signal: grant.signal,
    mode() {},
    notice() {},
    submit: (u: Utterance) => entries.push(u),
  };
  const bridge = voiceBridge(controls, "rtc_call", {} as MediaStream);
  const input = {
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "voice_1",
    transcript: "Создай чат в personal и напиши в нём привет и пока",
  };
  for (const change of [
    { type: "response.output_audio_transcript.done" },
    { type: "conversation.item.input_audio_transcription.delta" },
    { type: "response.done", response: { status: "completed" } },
    { role: "assistant" },
    { content_index: 2 },
    { item_id: "" },
    { transcript: " " },
    { item_id: "/bad/item" },
  ])
    bridge.received({ ...input, ...change });
  expect(entries).toHaveLength(0);
  bridge.received(input);
  bridge.received({ ...input, transcript: "different" });
  bridge.enable(false);
  bridge.received({ ...input, item_id: "muted" });
  bridge.enable(true);
  bridge.received({ ...input, item_id: "muted" });
  bridge.received(input);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    call: "rtc_call",
    utterance: "voice_1",
    text: input.transcript,
  });
  bridge.received({ ...input, item_id: "voice_2" });
  expect(entries).toHaveLength(2);
  expect(entries[0].request).not.toBe(entries[1].request);
  bridge.close();
  bridge.received({ ...input, item_id: "closed" });
  expect(entries.every((e) => e.signal.aborted)).toBe(true);
  const second = voiceBridge(controls, "rtc_second", {} as MediaStream);
  second.received(input);
  expect(entries).toHaveLength(3);
  grant.abort();
  second.received({ ...input, item_id: "after" });
  expect(entries[2].signal.aborted).toBe(true);
  expect(entries).toHaveLength(3);
});
