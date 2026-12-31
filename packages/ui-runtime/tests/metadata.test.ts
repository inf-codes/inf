import { expect, test } from "bun:test";
import { MetadataCache } from "../src/metadata";

const identity = { networkId: "team", nodeId: "mac" };
const plugin = { id: "provider", version: "1", bindingRevision: 4 };

test("a metadata request coalesces discovery, stays fresh 30 seconds and retains successful rows through a failed refresh", async () => {
  let now = 0;
  let calls = 0;
  const cache = new MetadataCache(() => now);
  const key = cache.key(identity, plugin, "models");
  const fetch = async () => [++calls];
  const pending = cache.load(key, fetch);
  expect(cache.load(key, fetch, true)).toBe(pending);
  expect(await pending).toEqual([1]);
  now = 29_999;
  expect(await cache.load(key, fetch)).toEqual([1]);
  now++;
  const refresh = cache.load(key, async () => {
    throw Error("offline");
  });
  expect(cache.peek(key)).toEqual([1]);
  await expect(refresh).rejects.toThrow("offline");
  expect(cache.peek(key)).toEqual([1]);
  expect(await cache.load(key, fetch)).toEqual([2]);
  expect(await cache.load(key, fetch, true)).toEqual([3]);
  now += 10 * 60_000;
  expect(cache.peek(key)).toBeUndefined();
  expect(await cache.load(key, fetch)).toEqual([4]);
});

test("stale completions cannot leak across clients, networks, nodes, binaries or plugin versions", async () => {
  const cache = new MetadataCache();
  const key = cache.key(identity, plugin, "check");
  const deferred = Promise.withResolvers<string>();
  const first = cache.load(key, () => deferred.promise);
  cache.invalidate(key);
  await cache.load(key, async () => "new");
  deferred.resolve("old");
  await first;
  expect(cache.peek(key)).toBe("new");
  expect(new MetadataCache().peek(key)).toBeUndefined();
  for (const other of [
    cache.key({ ...identity, networkId: "personal" }, plugin, "check"),
    cache.key({ ...identity, nodeId: "laptop" }, plugin, "check"),
    cache.key(identity, { ...plugin, id: "other" }, "check"),
    cache.key(identity, { ...plugin, version: "2" }, "check"),
    cache.key(identity, { ...plugin, bindingRevision: 5 }, "check"),
    cache.key(identity, plugin, "other"),
  ])
    expect(cache.peek(other)).toBeUndefined();
  for (let i = 0; i < 32; i++) await cache.load(String(i), async () => i);
  expect(cache.peek(key)).toBeUndefined();
  expect(cache.peek("31")).toBe(31);
});
