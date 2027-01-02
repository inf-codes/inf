import { expect, test } from "bun:test";
import { gateway } from "../gateway/index";
import { provision } from "../gateway/pin";
import type { Directory } from "../protocol";

const config = {
  base: "https://upstream.example.org/dots/",
  user: "my-user",
  account: "my-account",
  access: "synthetic-access",
  token: "g".repeat(48),
};
const url = "https://gateway.example.org/v1/dots";
const request = "eeeeeeee-ffff-4111-8222-aaaaaaaabbbb";
const room = "1".repeat(32);
const dot = "helper";
const profile = {
  id: dot,
  display_name: "Helper",
  scope: "personal",
  created_by_me: true,
  messaging_room_id: room,
};
const membership = {
  id: room,
  aeon_id: dot,
  membership_status: "active",
  members: [
    { account_user_id: config.user },
    { account_user_id: "member", aeon_id: dot },
  ],
};
const personal = { id: config.account, structure: "personal" };
const ack = {
  id: "receipt",
  role: "user",
  account_user_id: config.user,
  request_id: request,
  content: { text: "Hello" },
  created_at: "2026-03-16T08:03:00Z",
};
const response = {
  id: "reply",
  role: "user",
  account_user_id: "member",
  content: { text: "Hi" },
  created_at: "2026-03-16T08:03:01Z",
};
const roomPath = `messaging/rooms/${room}`;
const directory = "tbo?limit=25&include_room_preview=false";
const inventory = "wham/accounts/check";
const history = `${roomPath}/messages?limit=20`;
function setup() {
  const calls: { path: string; init: RequestInit }[] = [];
  const data: Record<string, unknown> = {
    [inventory]: { accounts: [personal] },
    [directory]: {
      items: [
        profile,
        { ...profile, id: "shared", scope: "shared" },
        { ...profile, id: "deleting", status: "deleting" },
      ],
    },
    [`tbo/${dot}`]: profile,
    [roomPath]: membership,
    [`${roomPath}/messages`]: ack,
    [history]: { items: [response, ack] },
  };
  const handler = gateway(config, async (url, init) => {
    const path = url.slice(config.base.length);
    calls.push({ path, init });
    if (!url.startsWith(config.base) || !(path in data))
      throw Error("Unexpected route");
    const result = data[path];
    return result instanceof Response ? result : Response.json(result);
  });
  const rpc = (body: unknown, token = config.token) =>
    handler(
      new Request(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
  async function link() {
    const res = await rpc({ op: "directory" });
    expect(res.status).toBe(200);
    const { owner, dots } = (await res.json()) as Directory;
    expect(dots).toEqual([{ id: dot, name: "Helper", room, paused: false }]);
    return { dot, room, owner };
  }
  return { rpc, link, calls, data };
}

test("operator pinning declares a single HTTPS bearer-bound endpoint and rejects alternate destinations", () => {
  const built = provision(url);
  expect(built.entries.server).toBe("gateway/server.ts");
  expect("binaries" in built).toBe(false);
  expect(built.permissions).not.toContain("companion.request");
  expect(built.permissions.some((p) => p.startsWith("companion."))).toBe(false);
  expect(built.viewPermissions).not.toContain("rpc:inf.dots/authorize");
  expect(built.viewPermissions).not.toContain("microphone");
  expect(built.viewPermissions).not.toContain("voice.transcribeLocal");
  expect(built.viewPermissions).not.toContain("rpc:inf.conversation/send");
  expect(built.viewPermissions).toContain("secrets.set");
  expect(built.permissions).not.toContain("secrets.use:dots/account");
  expect(built.permissions).toContain("http.request:dots");
  expect(built.permissions).toContain("secrets.use:dots/token");
  expect(built.http).toEqual({
    dots: { url, method: "POST", authorization: { set: "dots", key: "token" } },
  });
  for (const input of [
    "http://gateway.example.org/v1/dots",
    "https://127.0.0.1/v1/dots",
    "https://local.local/v1/dots",
    "https://key@host.example.org/v1/dots",
    `${url}?token=bad`,
    `${url}#fragment`,
    `${url}/send`,
  ]) {
    expect(() => provision(input)).toThrow();
  }
});

test("bad gateway credentials, invalid route parameters and header overrides never reach upstream", async () => {
  const s = setup();
  expect((await s.rpc({ op: "directory" }, "x".repeat(48))).status).toBe(401);
  for (const body of [
    { op: "delete" },
    { op: "directory", base: "https://other.invalid" },
    { op: "send", dot: "../private", room, owner: "x", request, text: "test" },
    { op: "history", dot, room, owner: "x", headers: {} },
  ]) {
    expect((await s.rpc(body)).status).toBe(400);
  }
  expect(s.calls).toEqual([]);
  const unused = async () => Response.json({});
  expect(() => gateway({ ...config, access: config.token }, unused)).toThrow();
  expect(() =>
    gateway({ ...config, base: "http://upstream.example.org/" }, unused),
  ).toThrow();
});

test("directory pages use escaped cursors and fail closed on loops", async () => {
  const s = setup();
  const path = `${directory}&cursor=a%26b`;
  s.data[directory] = { items: [], cursor: "a&b" };
  s.data[path] = { items: [profile] };
  await s.link();
  expect(s.calls.at(-1)?.path).toBe(path);
  s.data[path] = { items: [], cursor: "a&b" };
  expect((await s.rpc({ op: "directory" })).status).toBe(502);
});

test("only the configured, active personal account can be used", async () => {
  const s = setup();
  for (const accounts of [
    [],
    [personal, personal],
    [{ ...personal, structure: "workspace" }],
    [{ ...personal, is_deactivated: true }],
    [{ ...personal, id: "other" }],
    [{ ...personal, can_access_with_session: false }],
    [{ ...personal, is_fedramp_compliant_workspace: true }],
  ]) {
    s.data[inventory] = { accounts };
    expect((await s.rpc({ op: "directory" })).status).toBe(403);
  }
  expect(s.calls.every((call) => call.path === inventory)).toBe(true);
  s.data[inventory] = {
    account_ordering: [config.account],
    accounts: {
      [config.account]: {
        account: { account_id: config.account, structure: "personal" },
      },
    },
  };
  await s.link();
});

test("no mutation on changed user, Dot, room, membership or paused state", async () => {
  const s = setup();
  const address = await s.link();
  const send = { ...address, op: "send", request, text: "Hello" };
  expect((await s.rpc({ ...send, owner: "different" })).status).toBe(409);
  for (const change of [
    { scope: "shared" },
    { is_paused: true },
    { created_by_me: false },
    { messaging_room_id: "2".repeat(32) },
    { id: "other" },
  ]) {
    s.data[`tbo/${dot}`] = { ...profile, ...change };
    expect((await s.rpc(send)).status).toBe(409);
  }
  s.data[`tbo/${dot}`] = profile;
  for (const change of [
    { aeon_id: "other" },
    { membership_status: "left" },
    { members: [...membership.members, {}] },
    { members: [{ account_user_id: "other" }, membership.members[1]] },
  ]) {
    s.data[roomPath] = { ...membership, ...change };
    expect((await s.rpc(send)).status).toBe(409);
  }
  expect(s.calls.some(({ init }) => init.method === "POST")).toBe(false);
});

test("real gateway wire contract ties the direct text, idempotency token, acknowledgement and reply together", async () => {
  const s = setup();
  const address = await s.link();
  const sent = await s.rpc({ ...address, op: "send", request, text: "Hello" });
  expect(await sent.json()).toEqual({ id: ack.id, request });
  const history = await s.rpc({ ...address, op: "history" });
  expect(await history.json()).toMatchObject({
    items: [
      { mine: true, text: "Hello" },
      { mine: false, text: "Hi" },
    ],
  });
  const writes = s.calls.filter((call) => call.init.method === "POST");
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe(`${roomPath}/messages`);
  expect(JSON.parse(String(writes[0].init.body))).toEqual({
    content: { text: "Hello", attachments: [] },
    request_id: request,
    idempotency_token: request,
  });
  for (const { init } of s.calls) {
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${config.access}`,
      "ChatGPT-Account-Id": config.account,
    });
    expect(JSON.stringify(init)).not.toContain(config.token);
  }
});

test("uncertain acknowledgement yields a redacted error with no second POST", async () => {
  const s = setup();
  const address = await s.link();
  s.data[`${roomPath}/messages`] = { ...ack, request_id: "unknown" };
  const result = await s.rpc({
    ...address,
    op: "send",
    request,
    text: "Hello",
  });
  expect(result.status).toBe(502);
  expect(await result.text()).toBe("");
  expect(s.calls.filter((call) => call.init.method === "POST")).toHaveLength(1);
});

test("history filters strangers, progress, system rows, deleted data and duplicates", async () => {
  const s = setup();
  const address = await s.link();
  s.data[history] = {
    items: [
      response,
      ack,
      ack,
      { ...response, id: "other", account_user_id: "stranger" },
      { ...response, id: "hidden", role: "system" },
      { ...response, id: "gone", deleted_at: "2026-03-16T08:04:00Z" },
      { ...response, id: "pending", generation: { status: "in_progress" } },
      {
        ...response,
        id: "empty",
        content: { attachments: [{ type: "image" }] },
      },
    ],
  };
  const result = await s.rpc({ ...address, op: "history" });
  expect(await result.json()).toEqual({
    items: [
      { id: ack.id, mine: true, text: "Hello", at: Date.parse(ack.created_at) },
      {
        id: response.id,
        mine: false,
        text: "Hi",
        at: Date.parse(response.created_at),
      },
    ],
  });
  expect(s.calls.some(({ init }) => init.method === "POST")).toBe(false);
});

test("a text gateway refuses calls and obsolete provider waits", async () => {
  const s = setup();
  const address = await s.link();
  const before = s.calls.length;
  for (const operation of [
    { op: "wait", after: ack.id, request },
    { op: "voice", action: "stop", call: "rtc_mock" },
  ])
    expect((await s.rpc({ ...address, ...operation })).status).toBe(400);
  expect(s.calls).toHaveLength(before);
});

test("upstream errors and credential echoes never reach the plugin", async () => {
  const s = setup();
  const address = await s.link();
  for (const event of [
    new Response("hidden upstream error", { status: 500 }),
    { items: [{ ...response, content: { text: config.access } }] },
    { items: [{ ...response, content: { text: config.token } }] },
  ]) {
    s.data[history] = event;
    const result = await s.rpc({ ...address, op: "history" });
    expect(result.status).toBe(502);
    expect(await result.text()).toBe("");
  }
});
