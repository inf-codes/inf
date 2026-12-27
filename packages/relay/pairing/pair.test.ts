import { expect, test } from "bun:test";
import { pair } from "./pair";

const url = "wss://relay.example.com/v1/state";

test("each pair has independent relay tokens and a shared key known only to those two devices", () => {
  const { links, nodes, rooms } = pair(url, ["mac", "server", "laptop"]);
  const parsed = new URL(links[0].link);
  expect(parsed.search).toBe("");
  expect(parsed.host).toBe("pair");
  const phone = JSON.parse(
    Buffer.from(parsed.hash.slice(1), "base64url").toString(),
  ) as (typeof nodes)[number];
  const devices = [...nodes, phone];
  const allTokens = rooms.flatMap(({ left, right }) => [left, right]);
  const keys = new Set<string>();

  expect(phone.id).toBe("mobile");
  expect(rooms.length).toBe(6);
  expect(new Set(allTokens).size).toBe(12);

  for (const device of devices) {
    expect(device.peers.length).toBe(3);
    expect(device.group).toMatch(/^[a-f0-9]{32}$/);
    expect(device.group).toBe(phone.group);
    expect(device.relay).toBe(url);
    for (const peer of device.peers) {
      const reverse = devices
        .find(({ id }) => id === peer.id)
        ?.peers.find(({ id }) => id === device.id);
      expect(reverse?.key).toBe(peer.key);
      expect(peer.key).toMatch(/^[a-f0-9]{64}$/);
      expect(allTokens).not.toContain(peer.key);
      expect(
        rooms.some(
          ({ left, right }) =>
            (left === peer.token && right === reverse?.token) ||
            (right === peer.token && left === reverse?.token),
        ),
      ).toBe(true);
      keys.add(peer.key);
    }
  }
  expect(keys.size).toBe(rooms.length);
});

test("two phones get separate access to the same three hosts without a phone-to-phone connection", () => {
  const { nodes, rooms, links } = pair(
    url,
    ["mac", "server", "laptop"],
    ["iphone", "pixel"],
  );
  expect(rooms.length).toBe(9);
  expect(links.map(({ id }) => id)).toEqual(["iphone", "pixel"]);
  const phoneKeys = new Set<string>();
  for (const { id, link } of links) {
    const phone = JSON.parse(
      Buffer.from(new URL(link).hash.slice(1), "base64url").toString(),
    ) as (typeof nodes)[number];
    expect(phone.id).toBe(id);
    expect(phone.kind).toBe("phone");
    expect(phone.peers.map((peer) => peer.id)).toEqual([
      "mac",
      "server",
      "laptop",
    ]);
    for (const peer of phone.peers) {
      expect(peer.kind).toBe("server");
      phoneKeys.add(peer.key);
    }
  }
  expect(phoneKeys.size).toBe(6);
  expect(() => pair(url, ["mac"], ["mac"])).toThrow();
});

test("unsafe paths, ambiguous device names and insecure remote WebSockets are rejected", () => {
  for (const ids of [
    [],
    ["a", "a"],
    ["../mac"],
    ["mobile"],
    ["relay"],
    ["Mac"],
    [""],
  ]) {
    expect(() => pair(url, ids)).toThrow();
  }
  for (const invalid of [
    "ws://example.com/v1/state",
    "https://example.com/v1/state",
    `${url}?token=a`,
    `${url}#x`,
    `${url}/`,
    url.replace("relay", "user@relay"),
  ]) {
    expect(() => pair(invalid, ["mac"])).toThrow();
  }
  expect(pair("ws://127.0.0.1:8787/v1/state", ["mac"]).local).toBe(true);
});
