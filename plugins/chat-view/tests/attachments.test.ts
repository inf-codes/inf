import { expect, test } from "bun:test";
import type { Turn } from "@inf.codes/ui-runtime";
import { loadFiles } from "../attachments";

const image = { name: "test.png", mime: "image/png" };
const input = { name: "test.txt", mime: "text/plain" };
const turn = {
  id: "turn",
  imagesChunked: true,
  images: [image],
  attachments: [input],
} as Turn;
const full = "A".repeat(1024 * 1024);
const final = { ...image, data: "/w==", more: false };

function fixture(...pages: unknown[]) {
  const requests: unknown[] = [];
  const query: Parameters<typeof loadFiles>[0] = async <T>(
    method: string,
    args: Record<string, unknown>,
  ) => {
    expect(method).toBe("plugin.call");
    expect(args.plugin).toBe("inf.conversation");
    expect(args.method).toBe("attachments");
    requests.push(args.params);
    return pages.shift() as T;
  };
  return { requests, query };
}

test("small outputs and original attachments use the single-read API", async () => {
  const result = [{ ...image, data: "AAAA" }];
  const original = [{ ...input, data: "dGVzdA==" }];
  const { query, requests } = fixture(result, original);
  expect(
    await loadFiles(query, { ...turn, imagesChunked: undefined }, true),
  ).toEqual(result);
  expect(await loadFiles(query, turn, false)).toEqual(original);
  expect(requests).toEqual([
    { turnId: turn.id, output: true },
    { turnId: turn.id },
  ]);
});

test("large outputs are fetched sequentially with distinct offsets per image", async () => {
  const second = { name: "second.jpg", mime: "image/jpeg" };
  const { query, requests } = fixture(
    [{ ...image, data: full, more: true }],
    [final],
    [{ ...second, data: full, more: false }],
  );
  expect(
    await loadFiles(query, { ...turn, images: [image, second] }, true),
  ).toEqual([
    { ...image, data: full + final.data },
    { ...second, data: full },
  ]);
  expect(requests).toEqual([
    { turnId: turn.id, output: true, index: 0, offset: 0 },
    { turnId: turn.id, output: true, index: 0, offset: full.length },
    { turnId: turn.id, output: true, index: 1, offset: 0 },
  ]);
});

test("reject malformed or mismatched chunks before making another request", async () => {
  for (const page of [
    [],
    [final, final],
    [{ ...final, name: "changed.png" }],
    [{ ...final, mime: "text/plain" }],
    [{ ...final, more: undefined }],
    [{ ...final, more: true }],
    [{ ...final, data: "" }],
    [{ ...final, data: "AAA" }],
    [{ ...final, data: "=/w=" }],
    [{ ...final, data: `${full}AAAA` }],
  ]) {
    const { query, requests } = fixture(page);
    await expect(loadFiles(query, turn, true)).rejects.toThrow("unavailable");
    expect(requests.length).toBe(1);
  }
});

test("bound image count and encoded size across all images of a turn", async () => {
  const { query, requests } = fixture(
    [{ ...image, data: full, more: false }],
    ...Array(24).fill([{ ...image, data: full, more: true }]),
  );
  await expect(
    loadFiles(query, { ...turn, images: Array(17).fill(image) }, true),
  ).rejects.toThrow("unavailable");
  expect(requests.length).toBe(0);
  await expect(
    loadFiles(query, { ...turn, images: [image, image] }, true),
  ).rejects.toThrow("unavailable");
  expect(requests.length).toBe(24);
});

test("stop a chunk transfer on cancellation", async () => {
  const { query, requests } = fixture(
    [{ ...image, data: full, more: true }],
    [final],
  );
  const controller = new AbortController();
  const pending = loadFiles(query, turn, true, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(requests.length).toBe(1);
});
