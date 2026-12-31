import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  fetchMetadata,
  type RepositoryMetadata,
  repositoryUrl,
} from "../../../plugins/marketplace/repositories";

const link = {
  id: "alice.reader",
  repository: "https://github.com/Alice/reader",
};
const raw = "https://raw.githubusercontent.com/Alice/reader/HEAD/";
const plugin = {
  id: link.id,
  name: "Reader",
  description: "Search the workspace",
};
const cache = new Map<string, string>();
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const request = globalThis.fetch;
const updates: RepositoryMetadata[] = [];
function record(id: string, metadata: RepositoryMetadata) {
  expect(id).toBe(link.id);
  updates.push(metadata);
}
function respond(
  callback: (url: string, init?: RequestInit) => Promise<Response>,
) {
  globalThis.fetch = Object.assign(
    (url: string | URL | Request, init?: RequestInit) =>
      callback(String(url), init),
    { preconnect: request.preconnect },
  );
}

beforeEach(() => {
  cache.clear();
  updates.length = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => cache.get(key) ?? null,
      setItem: (key: string, value: string) => cache.set(key, value),
    },
  });
});
afterEach(() => {
  globalThis.fetch = request;
  if (storage) Object.defineProperty(globalThis, "localStorage", storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("only owner-matched public community GitHub repositories can request metadata", async () => {
  expect(repositoryUrl(`${link.repository}/`)).toBe(link.repository);
  const invalid = [
    "https://github.com.evil.example/alice/reader",
    "https://github.com@evil.example/alice/reader",
    "http://github.com/alice/reader",
    `${link.repository}.git`,
    `${link.repository}?ref=other`,
    `${link.repository}/../another`,
    "https://github.com/alice/..",
    "https://github.com/alice/%2Fprivate",
  ];
  for (const url of invalid) expect(repositoryUrl(url)).toBeUndefined();
  let calls = 0;
  respond(async () => {
    calls++;
    return Response.json(plugin);
  });
  await fetchMetadata(
    [
      ...invalid.map((repository) => ({ id: link.id, repository })),
      { id: "inf.reader", repository: "https://github.com/inf/reader" },
      { ...link, id: "another.reader" },
      { ...link, id: "alice..reader" },
    ],
    record,
  );
  expect(calls).toBe(0);
});

test("manifest projection resolves repository-relative assets and discards executable fields", async () => {
  const calls: [string, RequestInit | undefined][] = [];
  respond(async (url, init) => {
    calls.push([url, init]);
    return Response.json({
      ...plugin,
      version: "2.0.1",
      author: "Alice",
      category: "Files",
      usage: "Choose a file.",
      permissions: ["files.read"],
      viewPermissions: ["rpc:alice.reader/read"],
      keywords: ["file"],
      icon: "./art/icon.svg",
      readme: "docs/Read me.md",
      screenshots: { en: ["image.png", "../bad.png"], ru: ["docs/image.webp"] },
      entries: { server: "malicious.js" },
      source: "Built-in",
      repository: "https://example.com/",
    });
  });
  await fetchMetadata([link], record);
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe(`${raw}plugin.json`);
  expect(calls[0][1]).toMatchObject({
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  expect(updates).toEqual([
    {
      name: plugin.name,
      description: plugin.description,
      version: "2.0.1",
      author: "Alice",
      category: "Files",
      usage: "Choose a file.",
      permissions: ["files.read"],
      viewPermissions: ["rpc:alice.reader/read"],
      keywords: ["file"],
      icon: `${raw}art/icon.svg`,
      readme: `${link.repository}/blob/HEAD/docs/Read%20me.md`,
      screenshots: { en: [`${raw}image.png`], ru: [`${raw}docs/image.webp`] },
    },
  ]);
  expect([...cache.values()][0]).not.toContain("malicious");
});

test("untrusted links and malformed optional fields never appear on cards", async () => {
  respond(async () =>
    Response.json({
      ...plugin,
      readme: "https://example.org/README.md",
      icon: "data:image/svg+xml,bad",
      screenshots: [
        "file.png",
        "//evil/x.png",
        "x/%2e%2e/x.png",
        "x\\bad.png",
        "script.js",
      ],
      permissions: ["files.read", {}],
      viewPermissions: [null],
      keywords: { arbitrary: "data" },
      category: [],
      version: "not a version",
    }),
  );
  await fetchMetadata([link], record);
  expect(updates).toEqual([
    {
      name: plugin.name,
      description: plugin.description,
      screenshots: [`${raw}file.png`],
    },
  ]);
});

test("an invalid, oversized or unavailable manifest does not block other repositories", async () => {
  const replies = [
    Response.json({ ...plugin, id: "alice.another" }),
    new Response("bad json"),
    new Response("", { status: 404 }),
    Response.json({
      ...plugin,
      id: "alice.test3",
      code: "x".repeat(128 * 1024),
    }),
    Response.json({ ...plugin, id: "alice.test4", icon: "ph:book-open" }),
  ];
  const links = replies.map((_, i) => ({
    id: `alice.test${i}`,
    repository: `https://github.com/alice/test${i}`,
  }));
  let active = 0;
  let high = 0;
  respond(async (url) => {
    high = Math.max(high, ++active);
    await Promise.resolve();
    active--;
    return replies[Number(url.match(/test(\d+)/)?.[1])];
  });
  const found: string[] = [];
  await fetchMetadata(links, (id, metadata) =>
    found.push(`${id}:${metadata.icon}`),
  );
  expect(found).toEqual(["alice.test4:ph:book-open"]);
  expect(high).toBe(4);
});

test("cache expires, refresh bypasses it and offline reads retain valid metadata", async () => {
  let calls = 0;
  const now = Date.now();
  const clock = spyOn(Date, "now").mockReturnValue(now);
  try {
    respond(async () => {
      if (++calls > 2) throw Error("offline");
      return Response.json({ ...plugin, name: `Version ${calls}` });
    });
    await fetchMetadata([link], record);
    await fetchMetadata([link], record);
    expect(calls).toBe(1);
    await fetchMetadata([link], record, { refresh: true });
    expect(updates.at(-1)?.name).toBe("Version 2");
    updates.length = 0;
    clock.mockReturnValue(now + 3_600_000);
    await fetchMetadata([link], record);
    expect(calls).toBe(3);
    expect(updates.map((item) => item.name)).toEqual(["Version 2"]);
    clock.mockReturnValue(now + 31 * 24 * 3_600_000);
    await fetchMetadata([link], record);
    expect(updates).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

test("aborting prevents a late result from updating cards or the cache", async () => {
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  respond(async (_, init) => {
    signal = init?.signal ?? undefined;
    return Response.json(plugin);
  });
  const loading = fetchMetadata([link], record, { signal: controller.signal });
  controller.abort();
  await loading;
  expect(signal?.aborted).toBe(true);
  expect(updates).toHaveLength(0);
  expect(cache.size).toBe(0);
});
