import { expect, test } from "bun:test";
import {
  check,
  checkIncoming,
  chunkBytes,
  maxBytes,
  prepareFile,
  prepareFiles,
  remainingBytes,
  size,
} from "./files";
import { needsUpload, uploadAttachments } from "./uploads";

test("the 35 MiB limit is per attachment, including PNGs kept out of the JS heap", async () => {
  const head = Buffer.from(
    "89504e470d0a1a0a0000000d494844520000000100000001",
    "hex",
  );
  const tail = Buffer.from("49454e44ae426082", "hex");
  const photo = new File(
    [head, new Uint8Array(maxBytes - head.length - tail.length), tail],
    "test.png",
    { type: "image/png" },
  );
  // The reader should request only the PNG header and trailer.
  photo.arrayBuffer = async () => {
    throw Error("Unexpected whole-file read");
  };
  const file = await prepareFile(photo);
  expect(size(file)).toBe(35 * 1024 * 1024);
  expect(file.mime).toBe("image/png");
  expect("blob" in file && file.blob === photo).toBe(true);
  expect(needsUpload([file])).toBe(true);
  expect(remainingBytes([file])).toBe(maxBytes);
  expect(() => check(Array(16).fill(file), "")).not.toThrow();
  expect(remainingBytes(Array(16).fill(file))).toBe(0);
  expect(() => check(Array(17).fill(file), "")).toThrow("16");
  await expect(prepareFiles([photo], Array(16).fill(file))).rejects.toThrow(
    "16",
  );
  await expect(prepareFile(new File([photo, "x"], "huge.png"))).rejects.toThrow(
    "35 MB",
  );
});

test("validate large text incrementally and preserve split UTF-8 characters", async () => {
  const text = new Uint8Array(3 * chunkBytes + 5).fill(65);
  text.set(new TextEncoder().encode("🎤"), chunkBytes - 2);
  const original = new File([text], "transcript.txt", { type: "text/plain" });
  original.arrayBuffer = async () => {
    throw Error("Unexpected whole-file read");
  };
  const item = await prepareFile(original);
  expect(item.mime).toBe("text/plain");
  expect(size(item)).toBe(text.length);
  expect(() => checkIncoming([item])).not.toThrow();
  text[chunkBytes] = 0xff;
  await expect(prepareFile(new File([text], "bad.txt"))).rejects.toThrow(
    "UTF-8",
  );
});

test("mixed drafts use bounded, ordered chunks and send only completed references", async () => {
  const tiny = await prepareFile(new File(["Привет"], "small.txt"));
  const larger = await prepareFile(
    new File([new Uint8Array(chunkBytes * 3 + 1).fill(120)], "large.txt"),
  );
  expect(needsUpload([tiny])).toBe(false);
  expect(needsUpload([tiny, larger])).toBe(true);
  const parts: { index: number; offset: number; data: string }[] = [];
  const progress: number[] = [];
  const refs = await uploadAttachments(
    async <T>(method: string, args: Record<string, unknown>) => {
      expect(method).toBe("plugin.call");
      expect(args.method).toBe("stageAttachment");
      const part = args.params as (typeof parts)[number];
      parts.push(part);
      return { uploadId: "file-" + part.index } as T;
    },
    "chat",
    "operation",
    [tiny, larger],
    (n) => progress.push(n),
    new AbortController().signal,
  );
  expect(refs).toEqual([
    { name: tiny.name, mime: tiny.mime, uploadId: "file-0" },
    { name: larger.name, mime: larger.mime, uploadId: "file-1" },
  ]);
  expect(parts.map((p) => [p.index, p.offset, p.data.length])).toEqual([
    [0, 0, 16],
    [1, 0, 1048576],
    [1, 1048576, 1048576],
    [1, 2097152, 1048576],
    [1, 3145728, 4],
  ]);
  expect(progress[0]).toBe(0);
  expect(progress.at(-1)).toBe(100);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
});

test("an older computer reports how to enable large files without an inline retry", async () => {
  const file = await prepareFile(new File(["example"], "sample.txt"));
  const calls: string[] = [];
  await expect(
    uploadAttachments(
      async (_, request) => {
        calls.push(String(request.method));
        throw { code: "method_not_found", message: "Method is not exported" };
      },
      "chat",
      "operation",
      [file],
      () => {},
      new AbortController().signal,
    ),
  ).rejects.toThrow("Update Inf on the selected computer");
  expect(calls).toEqual(["stageAttachment"]);
});
