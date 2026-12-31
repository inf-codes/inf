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

test("peek accepts a shorter freshness window without evicting retained metadata", async () => {
  let now = 0;
  const cache = new MetadataCache(() => now);
  const key = cache.key(identity, plugin, "status");
  await cache.load(key, async () => "connected");
  now = 29_999;
  expect(cache.peek(key, 30_000)).toBe("connected");
  now++;
  expect(cache.peek(key, 30_000)).toBeUndefined();
  expect(cache.peek(key)).toBe("connected");
  now = 10 * 60_000;
  expect(cache.peek(key, Infinity)).toBeUndefined();
});

test("prefix invalidation clears only one node's listings and notifies once", async () => {
  const cache = new MetadataCache();
  const scope = cache.key(identity, plugin, "github");
  const prefix = `${scope}/work/`;
  const other = cache.key({ ...identity, nodeId: "laptop" }, plugin, "github");
  const unrelated = [scope, `${scope}/projects/`, `${other}/work/prs`];
  for (const key of [...unrelated, `${prefix}prs`, `${prefix}issues`])
    await cache.load(key, async () => key);
  let notifications = 0;
  const unsubscribe = cache.subscribe(() => notifications++);
  cache.invalidatePrefix("");
  expect(cache.peek(`${prefix}prs`)).toBe(`${prefix}prs`);
  cache.invalidatePrefix(prefix);
  expect(cache.peek(`${prefix}prs`)).toBeUndefined();
  expect(cache.peek(`${prefix}issues`)).toBeUndefined();
  for (const key of unrelated) expect(cache.peek(key)).toBe(key);
  cache.invalidatePrefix(prefix);
  expect(notifications).toBe(1);
  unsubscribe();
});

test("prefix invalidation detaches pending reads and failed refreshes from newer results", async () => {
  const cache = new MetadataCache();
  const prefix = `${cache.key(identity, plugin, "github")}/work/`;
  const prs = `${prefix}prs`;
  const issues = `${prefix}issues`;
  const read = Promise.withResolvers<string>();
  const refresh = Promise.withResolvers<string>();
  await cache.load(issues, async () => "previous");
  const pending = cache.load(prs, () => read.promise);
  const retry = cache.load(issues, () => refresh.promise, true);
  cache.invalidatePrefix(prefix);
  const latest = cache.load(prs, async () => "current");
  expect(latest).not.toBe(pending);
  await latest;
  read.resolve("old");
  await pending;
  refresh.reject(Error("offline"));
  await expect(retry).rejects.toThrow("offline");
  expect(cache.peek(prs)).toBe("current");
  expect(cache.peek(issues)).toBeUndefined();
});
