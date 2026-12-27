import { expect, test } from "bun:test";
import type { PageMessage, ShellMessage } from "@inf.codes/mobile-bridge";
import { Client, preview, type Relay } from "../src/session";

const sample = {
  local: null,
  phoneId: "mobile",
  nodes: {
    mac: {
      online: true,
      snapshot: { revision: 1, plugins: { chats: ["hello"] } },
    },
  },
};
const idle = {
  local: null,
  phoneId: sample.phoneId,
  nodes: { mac: { online: false, snapshot: null } },
};
const command: Extract<PageMessage, { type: "dispatch" }> = {
  type: "dispatch",
  id: 2,
  target: "mac",
  action: { plugin: "chats", action: "send", payload: "text" },
};

function setup() {
  const events: ShellMessage[] = [];
  const controls: string[] = [];
  const pending: {
    op: string;
    session: number;
    reply: (result: unknown) => void;
  }[] = [];
  let session = 0;
  let errors = 0;
  const relay: Relay = {
    control(raw) {
      const { op } = JSON.parse(raw);
      controls.push(op);
      return JSON.stringify({
        Ok: op === "open" ? ++session : op === "preview" ? ["mac"] : null,
      });
    },
    exchange(raw) {
      const { op, session } = JSON.parse(raw);
      return new Promise((resolve) =>
        pending.push({
          op,
          session,
          reply: (result) => resolve(JSON.stringify(result)),
        }),
      );
    },
  };
  const client = new Client(relay, () => errors++);
  client.subscribe((e) => events.push(e));
  return { client, relay, events, controls, pending, errors: () => errors };
}

test("preview does not open a session and untrusted links never reach the page", () => {
  const { client, relay, events, controls } = setup();
  expect(preview(relay, "private")).toEqual(["mac"]);
  expect(controls).toEqual(["preview"]);
  for (const payload of [{ Ok: [] }, { Ok: [1] }, { Err: "invalid_payload" }]) {
    expect(() =>
      preview({ ...relay, control: () => JSON.stringify(payload) }, "private"),
    ).toThrow("invalid_payload");
  }
  client.start("private");
  client.start("private");
  client.stop();
  client.stop();
  expect(controls).toEqual(["preview", "open", "close"]);
  expect(JSON.stringify(events)).not.toContain("private");
});

test("background keeps a read-only snapshot, ignores stale readers and never replays requests", async () => {
  const { client, pending, events, errors } = setup();
  client.start("private");
  pending[0].reply({
    Ok: { ...sample, devices: { hidden: {} }, canPairPhone: true },
  });
  await Promise.resolve();
  expect(events.at(-1)).toEqual({ type: "view", view: sample });
  const sent = client.dispatch(command);
  expect(pending.map((r) => r.op)).toEqual(["next", "next", "dispatch"]);
  client.stop();
  const cached: ShellMessage = {
    type: "view",
    view: {
      local: null,
      phoneId: sample.phoneId,
      nodes: { mac: { ...sample.nodes.mac, online: false } },
    },
  };
  expect(events.at(-1)).toEqual(cached);
  await client.dispatch({ ...command, id: 3 });
  expect(events.at(-1)).toEqual({
    type: "response",
    id: 3,
    result: { Err: "offline" },
  });
  client.start("private");
  expect(pending[3].session).toBe(2);
  pending[1].reply({ Err: "offline" });
  pending[2].reply({ Ok: "late" });
  await sent;
  expect(events.at(-1)).toEqual({
    type: "response",
    id: 2,
    result: { Err: "outcome_unknown" },
  });
  pending[3].reply({ Ok: idle });
  await Promise.resolve();
  expect(events.at(-1)).toEqual(cached);
  pending[4].reply({ Ok: sample });
  await Promise.resolve();
  expect(events.at(-1)).toEqual({ type: "view", view: sample });
  expect(pending.filter((r) => r.op === "dispatch")).toHaveLength(1);
  expect(errors()).toBe(0);
  client.stop();
});

test("a replacement document receives no earlier reply and a failed native read closes its session", async () => {
  const { client, controls, pending, errors } = setup();
  client.start("private");
  const sent = client.dispatch(command);
  const replacement: ShellMessage[] = [];
  client.subscribe((m) => replacement.push(m));
  pending[1].reply({ Ok: "stale" });
  await sent;
  expect(replacement.map((m) => m.type)).toEqual(["view"]);
  pending[0].reply({ Err: "failed" });
  await Promise.resolve();
  expect(errors()).toBe(1);
  expect(controls).toEqual(["open", "close"]);
});
