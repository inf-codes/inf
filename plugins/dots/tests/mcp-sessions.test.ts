import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceProof, verifyDevice } from "../mcp/device";
import { Link } from "../mcp/link";
import { callback, client, origin, resource, scope } from "../mcp/protocol";
import { startBroker } from "../mcp/server";

const random = () => randomBytes(32).toString("base64url");
const challenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");
const local = (server: ReturnType<typeof startBroker>) =>
  `http://127.0.0.1:${server.port}`;
function form(
  server: string,
  path: string,
  params: Record<string, string>,
  source = origin,
  cookie = "",
) {
  return fetch(`${server}/dots/oauth/${path}`, {
    method: "POST",
    headers: { Origin: source, ...(cookie && { Cookie: cookie }) },
    body: new URLSearchParams(params),
    redirect: "manual",
  });
}
async function consent(server: string, cookie = "") {
  const verifier = random();
  const state = random();
  const q = new URLSearchParams({
    response_type: "code",
    code_challenge_method: "S256",
    state,
    client_id: client,
    resource,
    scope,
    redirect_uri: callback,
    code_challenge: challenge(verifier),
  });
  const reply = await fetch(`${server}/dots/oauth/authorize?${q}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
  expect(reply.status).toBe(200);
  const html = await reply.text();
  const id = html.match(/name="id" value="([\w-]+)"/)?.[1];
  if (!id) throw Error("Missing consent page");
  return { verifier, state, id, html };
}

const device = (binding: string) => {
  let secret: string | null = null;
  let revision = 0;
  let pair = "";
  const events: string[] = [];
  let release: () => void = () => {};
  let approvals = 0;
  let cancelled = 0;
  let link: Link;
  const attach = (server: string) => {
    const socket = () =>
      Reflect.construct(WebSocket, [
        `${server.replace("http:", "ws:")}/dots/link`,
        { headers: { Origin: "tauri://localhost" } },
      ]);
    link = new Link(socket);
    release = link.bind(
      (signal) => async (command) => {
        events.push(command.action);
        if (command.title === "Hold")
          await new Promise<void>((_, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                cancelled++;
                reject(Error());
              },
              { once: true },
            );
          });
        signal.throwIfAborted();
        return { items: [{ label: binding }] };
      },
      async (frame) => {
        if (frame.action === "enroll" || frame.action === "resume") {
          const { key, signature, $secret } = deviceProof(
            { ...frame, resume: frame.action === "resume", binding },
            secret,
          );
          if ($secret) secret = $secret;
          return { key, signature, revision: 1 };
        }
        if (frame.action === "connect") {
          pair = frame.pairing;
          approvals++;
          return { step: "manual" };
        }
        revision = frame.action === "remember" ? 1 : 0;
        return { ok: true };
      },
      revision,
    );
    if (!revision) link.connect();
  };
  async function wait(step: ReturnType<Link["read"]>["step"]) {
    await expect.poll(() => link.read().step).toBe(step);
  }
  async function authorize(server: string) {
    attach(server);
    await wait("manual");
    const { id, verifier, state } = await consent(server);
    expect(
      (await form(server, "approve", { id, pair }, "https://example.invalid"))
        .status,
    ).toBe(400);
    const approved = await form(server, "approve", { id, pair });
    expect(approved.status).toBe(303);
    const result = new URL(approved.headers.get("location") ?? "");
    expect(result.searchParams.get("state")).toBe(state);
    const issued = await form(server, "token", {
      client_id: client,
      resource,
      redirect_uri: callback,
      grant_type: "authorization_code",
      code_verifier: verifier,
      code: result.searchParams.get("code") ?? "",
    });
    expect(issued.status).toBe(200);
    await wait("linked");
    expect(revision).toBe(1);
    return (await issued.json()) as {
      access_token: string;
      refresh_token: string;
    };
  }
  return {
    events,
    authorize,
    attach,
    wait,
    close: () => release(),
    pair: () => pair,
    cancelled: () => cancelled,
    approvals: () => approvals,
    disconnect: () => link.disconnect(),
  };
};

function invoke(
  server: string,
  bearer: string,
  operationId: string,
  title = "Example",
) {
  return fetch(`${server}/dots/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: {
        name: "run",
        arguments: { action: "create", title, operationId },
      },
    }),
  });
}
async function use(server: string, bearer: string, operationId: string) {
  const reply = await invoke(server, bearer, operationId);
  expect(reply.status).toBe(200);
  return (await reply.json()).result;
}

test("ChatGPT can start before or after browser pairing. Only consent with the same browser and matching PKCE links the device", async () => {
  let now = Date.now();
  const broker = startBroker(0, ":memory:", () => now);
  const base = local(broker);
  const first = device("first"),
    second = device("second");
  const approve = (cookie: string, values: Record<string, string>) =>
    form(base, "approve", values, origin, cookie);
  const prepare = async (pair: string) => {
    const data = { browser: "1", pair };
    expect(
      (await form(base, "approve", data, "https://other.invalid")).status,
    ).toBe(400);
    const response = await approve("", data);
    expect(response.status).toBe(204);
    expect(response.headers.has("location")).toBe(false);
    const set = response.headers.get("set-cookie") ?? "";
    expect(set.includes(pair)).toBe(false);
    expect(set).toMatch(
      /^__Host-inf-dots=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=300; Secure; HttpOnly; SameSite=Lax$/,
    );
    expect((await approve("", data)).status).toBe(400);
    return set.split(";")[0] ?? "";
  };
  try {
    first.attach(base);
    second.attach(base);
    await Promise.all([first.wait("manual"), second.wait("manual")]);
    const oldTab = await consent(base);
    expect(oldTab.html).toContain('name="pair"');
    const one = await prepare(first.pair()),
      two = await prepare(second.pair());
    const waiting = { id: oldTab.id, check: "1" };
    expect((await approve("", waiting)).status).toBe(400);
    expect((await approve(two, waiting)).status).toBe(204);
    expect((await approve(one, waiting)).status).toBe(400);
    const fresh = await consent(base, `irrelevant=1; ${one}`);
    expect(fresh.html).not.toContain('name="pair"');
    expect(fresh.html.includes(first.pair())).toBe(false);
    const data = { id: fresh.id };
    expect((await approve("", data)).status).toBe(400);
    expect((await approve(two, data)).status).toBe(400);
    expect((await approve(one, { ...data, pair: second.pair() })).status).toBe(
      400,
    );
    const receipt = await approve(one, data);
    expect(receipt.status).toBe(303);
    expect(receipt.headers.get("set-cookie")).toContain("Max-Age=0");
    const location = new URL(receipt.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(callback);
    expect(location.searchParams.get("state")).toBe(fresh.state);
    expect(location.searchParams.get("iss")).toBe(origin);
    expect((await approve(one, data)).status).toBe(400);
    expect(
      (await approve("", { pair: first.pair(), id: (await consent(base)).id }))
        .status,
    ).toBe(400);
    const grant = {
      client_id: client,
      grant_type: "authorization_code",
      code: location.searchParams.get("code") ?? "",
      code_verifier: fresh.verifier,
    };
    const overrides: Record<string, string>[] = [
      { client_id: "other" },
      { resource: "" },
      { resource: "https://wrong.example" },
      { redirect_uri: "" },
      { redirect_uri: "https://wrong.example" },
      { scope: "unknown" },
      { code_verifier: oldTab.verifier },
    ];
    for (const bad of overrides) {
      expect((await form(base, "token", { ...grant, ...bad })).status).toBe(
        400,
      );
    }
    const duplicate = new URLSearchParams(grant);
    duplicate.append("client_id", client);
    expect(
      (
        await fetch(`${base}/dots/oauth/token`, {
          method: "POST",
          body: duplicate,
        })
      ).status,
    ).toBe(400);
    const issued = await form(base, "token", grant);
    expect(issued.status).toBe(200);
    expect((await form(base, "token", grant)).status).toBe(400);
    await first.wait("linked");
    const renewal = {
      grant_type: "refresh_token",
      client_id: client,
      refresh_token: (await issued.json()).refresh_token,
    };
    expect(
      (await form(base, "token", { ...renewal, resource: "invalid" })).status,
    ).toBe(400);
    expect((await form(base, "token", renewal)).status).toBe(200);
    expect(first.events).toEqual([]);
    expect(second.events).toEqual([]);
    now += 301000;
    expect((await approve(two, { id: oldTab.id })).status).toBe(400);
    expect((await consent(base, two)).html).toContain('name="pair"');
  } finally {
    first.close();
    second.close();
    await broker.stop();
  }
});

test("two grants remain isolated across link loss, server restart, replay, refresh and revocation", async () => {
  const dir = await mkdtemp(
    join(Bun.env.BB_THREAD_STORAGE ?? tmpdir(), "dots-db-"),
  );
  const file = join(dir, "test.sqlite");
  let time = Date.now();
  const start = () => startBroker(0, file, () => time);
  let server = start();
  let base = local(server);
  const a = device("Alice");
  const b = device("Bob");
  const op = random();
  try {
    const [alice, bob] = await Promise.all([
      a.authorize(base),
      b.authorize(base),
    ]);
    expect(alice.access_token).not.toBe(bob.access_token);
    expect(a.pair()).not.toBe(b.pair());
    const success = (label: string) => ({
      structuredContent: { items: [{ label }] },
    });
    const results = await Promise.all([
      use(base, alice.access_token, op),
      use(base, bob.access_token, op),
    ]);
    expect(results).toMatchObject([success("Alice"), success("Bob")]);
    const pending = invoke(base, alice.access_token, "lost-response", "Hold");
    await expect.poll(() => a.events.length).toBe(2);
    a.close();
    expect((await (await pending).json()).result.isError).toBe(true);
    expect(a.cancelled()).toBe(1);
    expect((await use(base, alice.access_token, "offline-1")).isError).toBe(
      true,
    );
    expect(b.events).toEqual(["create"]);
    b.close();
    await server.stop();
    const contents = await Bun.file(file).bytes();
    for (const text of [
      alice.access_token,
      alice.refresh_token,
      bob.access_token,
      bob.refresh_token,
      a.pair(),
      b.pair(),
      "Example",
      "lost-response",
      op,
      "Alice",
      "Bob",
    ])
      expect(Buffer.from(contents).includes(text)).toBe(false);

    server = start();
    base = local(server);
    a.attach(base);
    b.attach(base);
    await Promise.all([a.wait("linked"), b.wait("linked")]);
    expect(a.approvals()).toBe(1);
    expect(b.approvals()).toBe(1);
    for (const id of [op, "lost-response"])
      expect((await use(base, alice.access_token, id)).isError).toBe(true);
    expect(a.events).toHaveLength(2);
    expect((await use(base, bob.access_token, op)).isError).toBe(true);
    expect(await use(base, bob.access_token, "lost-response")).toMatchObject(
      success("Bob"),
    );
    expect(b.events).toHaveLength(2);
    time += 3601000;
    expect((await invoke(base, alice.access_token, random())).status).toBe(401);
    const refresh = (token: string) =>
      form(base, "token", {
        client_id: client,
        resource,
        grant_type: "refresh_token",
        refresh_token: token,
      });
    const next = await (await refresh(alice.refresh_token)).json();
    expect((await use(base, next.access_token, op)).isError).toBe(true);
    expect(await use(base, next.access_token, "valid-new")).toMatchObject(
      success("Alice"),
    );
    expect(
      (
        await form(base, "revoke", {
          client_id: client,
          token: next.refresh_token,
        })
      ).status,
    ).toBe(200);
    await a.wait("expired");
    expect((await invoke(base, next.access_token, "revoked-1")).status).toBe(
      401,
    );
    expect((await refresh(next.refresh_token)).status).toBe(400);
    const renewed = await (await refresh(bob.refresh_token)).json();
    expect(await use(base, renewed.access_token, "valid-new")).toMatchObject(
      success("Bob"),
    );
    expect(a.events.length).toBe(3);
    expect((await refresh(bob.refresh_token)).status).toBe(400);
    await b.wait("expired");
    expect((await invoke(base, renewed.access_token, random())).status).toBe(
      401,
    );
    expect((await refresh(renewed.refresh_token)).status).toBe(400);
    b.close();
    const later = device("Expiry");
    try {
      const current = await later.authorize(base);
      time += 31 * 86400000;
      expect((await refresh(current.refresh_token)).status).toBe(400);
      expect((await invoke(base, current.access_token, random())).status).toBe(
        401,
      );
    } finally {
      later.close();
    }
  } finally {
    a.close();
    b.close();
    await server.stop();
  }
});

test("consent may be declined and cannot be granted with a stale pairing", async () => {
  let now = Date.now();
  const broker = startBroker(0, ":memory:", () => now);
  const base = local(broker);
  const a = device("Cancel");
  try {
    a.attach(base);
    await a.wait("manual");
    const { id, state } = await consent(base);
    const cancel = await form(base, "approve", {
      id,
      pair: a.pair(),
      cancel: "1",
    });
    const result = new URL(cancel.headers.get("location") ?? "");
    expect(result.searchParams.get("state")).toBe(state);
    expect(result.searchParams.get("iss")).toBe(origin);
    expect(result.searchParams.get("error")).toBe("access_denied");
    expect(result.searchParams.has("code")).toBe(false);
    await a.wait("idle");
    expect(
      (
        await form(base, "approve", {
          id: (await consent(base)).id,
          pair: a.pair(),
        })
      ).status,
    ).toBe(400);
    a.close();
    a.attach(base);
    await a.wait("manual");
    now += 301000;
    expect(
      (
        await form(base, "approve", {
          id: (await consent(base)).id,
          pair: a.pair(),
        })
      ).status,
    ).toBe(400);
    expect(a.events).toEqual([]);
  } finally {
    a.close();
    await broker.stop();
  }
});

test("proof binds the one-use challenge, active profile and pairing mode", () => {
  const nonce = random();
  const { key, signature, $secret } = deviceProof(
    { nonce, binding: "one", resume: false },
    null,
  );
  const proof = { key, signature, type: "proof", resume: false };
  expect(verifyDevice(nonce, proof)).toBe(true);
  expect(verifyDevice(random(), proof)).toBe(false);
  expect(verifyDevice(nonce, { ...proof, resume: true })).toBe(false);
  expect(() =>
    deviceProof({ nonce, binding: "two", resume: true }, $secret ?? null),
  ).toThrow();
  expect(() =>
    deviceProof({ nonce, binding: "one", resume: true }, null),
  ).toThrow();
  expect(
    deviceProof({ nonce, binding: "one", resume: true }, $secret ?? null).key,
  ).toBe(key);
});

test("cancel while saving the first link waits for that revision and forgets it", async () => {
  const ready = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  const events: string[] = [];
  const socket = {
    close() {},
    send(data: string) {
      const frame = JSON.parse(data);
      events.push(frame.type);
    },
    onclose: null,
    onerror: null,
    onmessage: null as WebSocket["onmessage"],
  };
  const link = new Link(() => socket);
  const release = link.bind(
    () => async () => {
      throw Error("unexpected command");
    },
    async (input) => {
      if (input.action === "enroll") {
        const { key, signature } = deviceProof(
          { ...input, binding: "test", resume: false },
          null,
        );
        return { key, signature, revision: 7 };
      }
      if (input.action === "connect") return { step: "approve" };
      if (input.action === "remember") {
        ready.resolve();
        await saving.promise;
        events.push("saved");
        return { ok: true };
      }
      if (input.action === "forget") events.push(`forgot-${input.revision}`);
      return { ok: true };
    },
  );
  const receive = (payload: object) =>
    socket.onmessage?.call(
      socket as unknown as WebSocket,
      new MessageEvent("message", { data: JSON.stringify(payload) }),
    );
  try {
    link.connect();
    receive({ type: "challenge", nonce: random() });
    receive({ type: "pair", key: random() });
    receive({ type: "linked" });
    await ready.promise;
    const pending = link.disconnect();
    expect(link.read().step).toBe("closing");
    link.connect();
    saving.resolve();
    await pending;
    expect(events).toEqual(["proof", "revoke", "saved", "forgot-7"]);
    expect(link.read().step).toBe("idle");
    expect(link.native()).toBe(false);
  } finally {
    release();
  }
});
