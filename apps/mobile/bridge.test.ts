import { expect, test } from "bun:test";
import { bridge, createClient, invitation } from "./bridge";

const qr = `inf-pair-v1.W10.${"a".repeat(86)}`;
const manual = `W10.${"1".repeat(128)}`;
const response = (result: unknown) => JSON.stringify({ result });
const failure = (code: string) =>
  JSON.stringify({ error: { code, message: qr } });
const request = (method: string, params = {}) =>
  JSON.stringify({ id: 2, method, params });

function fixture(saved?: string) {
  const calls: string[] = [];
  let beginning = response({ fingerprint: "AA BB CC DD" });
  let finish = Promise.withResolvers<string>();
  let cancelFailed = false;
  const native = {
    async call(data: string) {
      const { method, params } = JSON.parse(data);
      calls.push(method);
      switch (method) {
        case "open":
          return saved ? response({ deviceId: saved }) : failure("not_paired");
        case "pair.begin":
        case "pair.replace":
          expect([qr, manual]).toContain(params.token);
          return beginning;
        case "pair.finish":
          return finish.promise;
        case "pair.cancel":
          return cancelFailed ? failure("transport_io") : response(null);
        case "peers":
          return response([
            { role: "node", deviceId: "desktop", online: true },
          ]);
        case "request":
          return response({ result: "ready" });
        default:
          throw Error("Unexpected native method");
      }
    },
  };
  return {
    native,
    calls,
    offline() {
      beginning = failure("peer_offline");
    },
    recover() {
      beginning = response({ fingerprint: "new" });
      finish = Promise.withResolvers<string>();
    },
    failCancel() {
      cancelFailed = true;
    },
    approve() {
      finish.resolve(response({ deviceId: "phone" }));
    },
    refuse() {
      finish.resolve(failure("invalid_invitation"));
    },
  };
}

test("notifications stay on the paired phone and cannot be requested before pairing", async () => {
  const calls: string[] = [];
  const notifications = async (method: string) => {
    calls.push(method);
    return { permission: "default" };
  };
  const fresh = createClient(fixture().native, undefined, notifications);
  await fresh.open();
  expect(
    (await fresh.send(request("notifications.request"))).error,
  ).toBeDefined();
  expect(calls).toEqual([]);
  const paired = fixture("phone");
  const client = createClient(paired.native, undefined, notifications);
  await client.open();
  for (const action of ["status", "request", "take", "dismiss"]) {
    const method = `notifications.${action}`;
    expect((await client.send(request(method))).result).toEqual({
      permission: "default",
    });
    expect(calls.at(-1)).toBe(method);
  }
  expect(
    (await client.send(request("notifications.show"))).error,
  ).toBeDefined();
  expect(paired.calls).toEqual(["open"]);
});

test("pairing accepts a single raw compact QR or manual token only", () => {
  expect(invitation(` ${qr}\n`)).toBe(qr);
  expect(invitation(manual)).toBe(manual);
  for (const text of [
    "",
    "https://example.test/",
    `inf.codes:${qr}`,
    `${qr}\n${manual}`,
    qr.slice(0, -1),
    `${manual}=`,
    "a".repeat(8192) + manual,
    "inf-pair-v1..signature",
  ])
    expect(invitation(text)).toBeUndefined();
});

test("native pairing requires owner approval before opening the same WebView session", async () => {
  const fake = fixture();
  const client = createClient(fake.native);
  const phases: string[] = [];
  const unsubscribe = client.subscribe(() =>
    phases.push(client.snapshot().phase),
  );
  await client.open();
  const attempt = client.join(qr);
  await expect(client.join(qr)).rejects.toThrow("Invalid invitation");
  expect(await attempt).toEqual({ fingerprint: "AA BB CC DD" });
  expect(client.snapshot()).toEqual({
    phase: "pending",
    fingerprint: "AA BB CC DD",
  });
  expect((await client.send(request("network.list"))).result).toMatchObject({
    mobile: true,
    configured: false,
    peers: [],
  });
  const get = request("network.call", {
    peer: "desktop",
    method: "state.snapshot",
    params: {},
  });
  expect((await client.send(get)).error).toBeDefined();
  expect(fake.calls).toEqual(["open", "pair.begin", "pair.finish"]);
  fake.approve();
  await expect.poll(() => client.snapshot().phase).toBe("connected");
  expect((await client.send(request("network.list"))).result).toMatchObject({
    configured: true,
    deviceId: "phone",
    peers: [{ deviceId: "desktop", online: true, role: "node" }],
  });
  expect((await client.send(get)).result).toBe("ready");
  await expect(client.join(manual)).rejects.toThrow("Invalid invitation");
  expect(phases).toEqual(["idle", "joining", "pending", "connected"]);
  unsubscribe();
});

test("decline or offline failure does not expose a token and permits a fresh attempt", async () => {
  const fake = fixture();
  const client = createClient(fake.native);
  fake.offline();
  const failed = await client.send(request("network.join", { token: qr }));
  expect(failed.error).toBeDefined();
  expect(JSON.stringify(failed)).not.toContain(qr);
  expect(client.snapshot()).toEqual({ phase: "idle", error: "unavailable" });
  fake.recover();
  await client.join(manual);
  fake.refuse();
  await expect
    .poll(() => client.snapshot())
    .toEqual({ phase: "idle", error: "refused" });
  expect(
    JSON.stringify(await client.send(request("network.list"))),
  ).not.toContain(qr);
  fake.recover();
  await client.join(qr);
  fake.approve();
  await expect.poll(() => client.snapshot().phase).toBe("connected");
});

test("a new scan cannot race the previous native cancellation", async () => {
  const fake = fixture();
  const client = createClient(fake.native);
  await client.join(manual);
  const cancelled = client.cancel();
  await expect(client.join(qr)).rejects.toThrow("Invalid invitation");
  expect(client.snapshot().phase).toBe("cancelling");
  fake.refuse();
  await cancelled;
  expect(client.snapshot()).toEqual({ phase: "idle" });
  fake.recover();
  await client.join(qr);
  const late = client.cancel();
  fake.approve();
  await late;
  expect(client.snapshot().phase).toBe("connected");
});

test("an unsuccessful cancellation retains the fingerprint while approval is pending", async () => {
  const fake = fixture();
  const client = createClient(fake.native);
  fake.failCancel();
  const { fingerprint } = await client.join(qr);
  await client.cancel();
  expect(client.snapshot()).toEqual({
    phase: "pending",
    cancelFailed: true,
    fingerprint,
  });
  fake.refuse();
  await expect.poll(() => client.snapshot().phase).toBe("idle");
});

test("locked profile requires retry and never triggers pair.begin", async () => {
  let calls = 0;
  const client = createClient({
    async call(raw) {
      expect(JSON.parse(raw).method).toBe("open");
      return ++calls === 1
        ? failure("transport_io")
        : response({ deviceId: "existing" });
    },
  });
  await client.open();
  expect(client.snapshot().phase).toBe("storage");
  await expect(client.join(qr)).rejects.toThrow("Invalid invitation");
  await client.open();
  expect(client.snapshot()).toEqual({
    phase: "connected",
    deviceId: "existing",
  });
});

test("legacy WebView bridge still joins with the original manual token", async () => {
  const fake = fixture();
  const send = bridge(fake.native);
  expect(await send(request("network.join", { token: manual }))).toEqual({
    id: 2,
    result: { fingerprint: "AA BB CC DD" },
  });
  fake.approve();
  await expect
    .poll(async () => (await send(request("network.list"))).result)
    .toMatchObject({ configured: true, deviceId: "phone" });
});

test("reconnect requires a native confirmation and keeps the original session until approval", async () => {
  const fake = fixture("revoked");
  const client = createClient(fake.native);
  await client.open();
  const old = client.session();
  const reconnect = request("network.reconnect");
  expect((await client.send(reconnect)).result).toBeNull();
  expect(client.reconnecting()).toBe(true);
  expect(
    (await client.send(request("network.join", { token: qr }))).error,
  ).toBeDefined();
  expect(fake.calls).toEqual(["open"]);
  await client.join(qr);
  expect(fake.calls).toEqual(["open", "pair.replace", "pair.finish"]);
  client.back();
  expect(client.snapshot().phase).toBe("pending");
  fake.refuse();
  await expect.poll(() => client.snapshot().phase).toBe("idle");
  client.back();
  expect(client.session()).toBe(old);
  expect(client.snapshot()).toEqual({
    phase: "connected",
    deviceId: "revoked",
  });
  fake.recover();
  await client.send(reconnect);
  await client.join(manual);
  fake.approve();
  await expect
    .poll(() => client.snapshot())
    .toEqual({ phase: "connected", deviceId: "phone" });
  expect(client.reconnecting()).toBe(false);
  expect((await client.send(reconnect, old)).error).toBe("Workspace changed");
});
