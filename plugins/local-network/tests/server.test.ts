import { afterEach, expect, test } from "bun:test";
import manifest from "../plugin.json";
import dispatch from "../server";

const address = "ws://192.168.1.5:38886/v1/lan";
const host = globalThis as {
  __infCall?: (method: string, params: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});

function bridge(...replies: unknown[]) {
  const calls: unknown[] = [];
  host.__infCall = (method, params) => {
    calls.push([method, JSON.parse(params)]);
    if (!replies.length) throw Error("Unexpected host call");
    return JSON.stringify({ ok: true, value: replies.shift() });
  };
  return calls;
}

test("the optional plugin limits the view to inspection and its two RPCs", () => {
  expect(manifest.optional).toBe(true);
  expect(manifest.permissions).toEqual(["lan.manage"]);
  expect(manifest.methods).toEqual(["status", "configure"]);
  expect(manifest.viewPermissions).toEqual([
    "identity.read",
    "network.read",
    "rpc:inf.local-network/status",
    "rpc:inf.local-network/configure",
  ]);
  expect(manifest.schemas.status).toEqual({
    type: "object",
    properties: {},
    additionalProperties: false,
  });
  expect(manifest.schemas.configure).toEqual({
    type: "object",
    additionalProperties: false,
    required: ["enabled"],
    properties: { enabled: { type: "boolean" } },
  });
});

test("opening, enabling, refreshing after a network change and disabling use the real SDK", async () => {
  const off = { enabled: false, address: null };
  const on = { enabled: true, address };
  const moved = { enabled: true, address: "ws://10.0.0.3:38886/v1/lan" };
  const calls = bridge(off, on, moved, { ...on, enabled: false });
  expect(await dispatch("status", {})).toEqual(off);
  expect(await dispatch("configure", { enabled: true })).toEqual(on);
  expect(await dispatch("status", {})).toEqual(moved);
  expect(await dispatch("configure", { enabled: false })).toEqual(off);
  expect(calls).toEqual([
    ["lan.status", {}],
    ["lan.configure", { enabled: true }],
    ["lan.status", {}],
    ["lan.configure", { enabled: false }],
  ]);
});

test("neither RPC accepts an address, credentials or authorization overrides", async () => {
  const calls = bridge();
  for (const input of [
    {},
    { enabled: null },
    { enabled: "true" },
    { enabled: 1 },
    { enabled: true, address },
    { enabled: true, authenticated: false },
    { enabled: true, token: "secret" },
    { enabled: false, port: 8888 },
  ]) {
    await expect(dispatch("configure", input)).rejects.toMatchObject({
      code: "invalid_params",
    });
  }
  await expect(dispatch("status", { enabled: true })).rejects.toMatchObject({
    code: "invalid_params",
  });
  await expect(dispatch("invite", {})).rejects.toMatchObject({
    code: "method_not_found",
  });
  expect(calls).toEqual([]);
});

test("host permission errors reach the client without retrying the write", async () => {
  let count = 0;
  host.__infCall = () => {
    count++;
    return JSON.stringify({
      ok: false,
      error: { code: "permission_denied", message: "Local owner only" },
    });
  };
  await expect(dispatch("configure", { enabled: true })).rejects.toMatchObject({
    code: "permission_denied",
    message: "Local owner only",
  });
  expect(count).toBe(1);
});

test("address and host-only fields never escape when the listener is unavailable", async () => {
  for (const enabled of [false, true]) {
    bridge({ enabled, address, error: "Port in use", secret: "hidden" });
    expect(await dispatch("configure", { enabled: true })).toEqual({
      enabled,
      address: null,
      error: "Port in use",
    });
  }
  bridge(
    { enabled: true, address, invitation: "hidden" },
    { enabled: "false", address },
  );
  expect(await dispatch("status", {})).toEqual({ enabled: true, address });
  await expect(dispatch("status", {})).rejects.toThrow("Could not verify");
});

test("the LAN address accepts exactly private IPv4 endpoints on the Inf transport route", async () => {
  for (const endpoint of [
    "10.0.0.1:1024",
    "172.16.0.2:7000",
    "172.31.255.254:65535",
    "192.168.20.1:3000",
  ]) {
    const valid = { enabled: true, address: `ws://${endpoint}/v1/lan` };
    bridge(valid);
    expect(await dispatch("status", {})).toEqual(valid);
  }
  for (const invalid of [
    null,
    "",
    "ws://10.1.1.1/v1/lan",
    "ws://10.1.1.1:3000/v1",
    "ws://user:pass@192.168.1.1:5000/v1/lan",
    `${address}?token=example`,
    `${address}#fragment`,
    address.replace("ws:", "http:"),
    ...[
      "0.0.0.0",
      "127.0.0.1",
      "169.254.1.2",
      "100.64.1.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.1.5",
      "203.0.113.1",
      "10.20.256.0",
      "10.01.1.1",
      "example.org",
      "[::1]",
    ].map((ip) => `ws://${ip}:5000/v1/lan`),
    ...["0", "1023", "08080", "65536"].map(
      (port) => `ws://10.1.2.3:${port}/v1/lan`,
    ),
  ]) {
    bridge({ enabled: true, address: invalid });
    expect(await dispatch("status", {})).toEqual({
      enabled: true,
      address: null,
      error: expect.stringContaining("private LAN address"),
    });
  }
});
