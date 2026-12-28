import { expect, mock, test } from "bun:test";
import { join } from "node:path";
import {
  type CommunityPlugin,
  community,
  communityIndex,
  screenshotSource,
} from "../../packages/app/plugin-sdk/src/community";
import { buildPackage } from "../../plugins/plugins/build";
import index from "../community.json";
import { inspect, readIndex, verifyChanges } from "../submit";

const source = `https://raw.githubusercontent.com/example/reports/${"a".repeat(40)}/dist/plugin.json`;
const shot = { path: "screenshots/report.webp", alt: "A report" };
const card: CommunityPlugin = {
  source,
  title: "Reports",
  version: "1.2.0",
  id: "reports",
  category: "Tools",
  description: "View sample reports",
  tags: ["reports"],
  sha256: "1".repeat(64),
  screenshots: [shot],
};

function read(...plugins: unknown[]) {
  return readIndex(JSON.stringify({ name: community, plugins }));
}

test("the public index is metadata only and reserves built-in IDs", () => {
  expect(readIndex(JSON.stringify(index))).toHaveLength(index.plugins.length);
  expect(read(card)).toEqual([card]);
  expect(() => read(card, card)).toThrow("duplicate");
  expect(() =>
    readIndex(JSON.stringify({ name: community, plugins: [], code: "inline" })),
  ).toThrow();
  for (const patch of [
    { id: "chats" },
    { app: "inline" },
    { source: communityIndex },
    { source: source.replace("example/reports", "inf-codes/inf") },
    { source: source.replace("a".repeat(40), "main") },
    { source: source.replace("dist", "..") },
    { source: `${source}?private=1` },
    { source: "path:example" },
    { sha256: "F".repeat(64) },
    { version: "1.0-beta" },
    { screenshots: Array(7).fill(shot) },
    { screenshots: [shot, shot] },
    { screenshots: [{ ...shot, alt: "" }] },
    { screenshots: [{ ...shot, code: "inline" }] },
    { screenshots: [{ ...shot, path: "../other.png" }] },
    { screenshots: [{ ...shot, path: "https://other.invalid/image.webp" }] },
    { screenshots: [{ ...shot, path: "nested/%2e%2e/image.png" }] },
    { screenshots: [{ ...shot, path: "demo.svg" }] },
  ])
    expect(() => read({ ...card, ...patch })).toThrow();
});

test("inspect and CI verify the author's exact bytes and screenshots without executing code", async () => {
  const bundle = await buildPackage(
    join(import.meta.dir, "../../examples/chat-count"),
  );
  const body = JSON.stringify(bundle);
  const image = Bun.file(
    join(import.meta.dir, "../../apps/web/app/assets/chat-phone-en.webp"),
  );
  const path = screenshotSource(source, shot.path);
  expect(path).toBe(source.replace("dist/plugin.json", shot.path));
  const fetcher = mock(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    if (url === path) return new Response(image);
    expect(url).toBe(source);
    return new Response(body);
  });
  const result = await inspect(source, fetcher);
  expect(result).toMatchObject({
    id: bundle.manifest.id,
    version: bundle.manifest.version,
    sha256: new Bun.CryptoHasher("sha256").update(body).digest("hex"),
  });
  const submission = { ...result, screenshots: [shot] };
  await verifyChanges([submission], [], fetcher);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    source,
    source,
    path,
  ]);
  fetcher.mockClear();
  await verifyChanges([submission], [submission], fetcher);
  expect(fetcher).not.toHaveBeenCalled();
  await expect(
    verifyChanges(
      [{ ...submission, source: source.replace("example", "another") }],
      [submission],
      fetcher,
    ),
  ).rejects.toThrow("publisher");
  await expect(
    verifyChanges(
      [{ ...submission, sha256: "0".repeat(64) }],
      [submission],
      fetcher,
    ),
  ).rejects.toThrow("higher version");
  expect(fetcher).not.toHaveBeenCalled();
  await expect(
    verifyChanges([{ ...submission, sha256: "0".repeat(64) }], [], fetcher),
  ).rejects.toThrow("SHA-256 mismatch");
  await expect(
    verifyChanges([{ ...submission, title: "Wrong" }], [], fetcher),
  ).rejects.toThrow("metadata mismatch");
  await expect(
    verifyChanges(
      [submission],
      [],
      async (url) => new Response(url === source ? body : "<svg/>"),
    ),
  ).rejects.toThrow();
  await expect(
    verifyChanges(
      [submission],
      [],
      async (url) =>
        new Response(
          url === source ? body : new Uint8Array(2 * 1024 * 1024 + 1),
        ),
    ),
  ).rejects.toThrow("too large");
});
