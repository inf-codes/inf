import { expect, mock, test } from "bun:test";
import {
  type Action,
  type Dispatch,
  isObject,
  type Json,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import {
  droppedFiles,
  prepareFile,
  prepareFiles,
} from "../chat-composer/files";
import {
  editFiles,
  insertFiles,
  removeFile,
} from "../chat-composer/inline-files";
import { AnnotatedText, queuedDownload } from "../chat-renderer/attachments";
import {
  chunkBytes,
  downloadAttachment,
  encodeChunk,
  fileName,
  imageUrl,
  inlineFile,
  maxBytes,
  messageText,
  readAttachments,
  uploadAttachments,
} from "./attachments";
import {
  blankDraft,
  canSend,
  readPage,
  steerDraft,
  submitDraft,
} from "./model";

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const png = () =>
  new File([Buffer.from(pixel, "base64")], "shot.png", { type: "image/png" });
const txt = () => new File(["<b>привет</b>"], "file.ts");
const target = { nodeId: "mac", id: "42" };

test("clipboard files and item fallback are exclusive and do not consume regular pasted text", () => {
  const file = png();
  const items = [
    { kind: "file", getAsFile: () => file },
    { kind: "string", getAsFile: () => null },
  ];
  const transfer = (files: File[]) =>
    ({ files, items }) as unknown as DataTransfer;
  expect(droppedFiles(null)).toEqual([]);
  expect(droppedFiles(transfer([file]))).toEqual([file]);
  expect(droppedFiles(transfer([]))).toEqual([file]);
  expect(
    droppedFiles({
      files: [],
      items: items.slice(1),
    } as unknown as DataTransfer),
  ).toEqual([]);
});

test("file input and paste use the same path-safe UTF-8 names, type checks and aggregate cap", async () => {
  const [photo, source] = await prepareFiles([png(), txt()], []);
  expect(imageUrl(photo)).toBe(`data:image/png;base64,${pixel}`);
  expect(imageUrl(source)).toBeUndefined();
  expect(source.mimeType).toBe("text/plain");
  expect(photo.id).not.toBe(source.id);
  expect(fileName("..")).toBe("file");
  const name = fileName(`a/b\\c:\u202e${"ю".repeat(300)}.png`);
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
  expect(name).toMatch(/^a_b_c__ю+\.png$/);
  for (const file of [
    new File([new Uint8Array([0xff, 0xff])], "binary.dat"),
    new File(["a\0b"], "binary"),
    new File(["<script>bad()</script>"], "bad.png", { type: "image/png" }),
    new File(["%PDF-"], "a.pdf", { type: "application/pdf" }),
    new File([Buffer.from(pixel, "base64").subarray(0, -1)], "truncated.png", {
      type: "image/png",
    }),
    new File([new Uint8Array([0xff, 0xd8, 0xff])], "truncated.jpg", {
      type: "image/jpeg",
    }),
    new File(["RIFFxxxxWEBPVP8Lxxxx"], "wrong-length.webp", {
      type: "image/webp",
    }),
  ])
    await expect(prepareFile(file)).rejects.toThrow("fileType");
  await expect(
    prepareFiles(Array.from({ length: 16 }, txt), [photo]),
  ).rejects.toThrow("fileLimit");
  await expect(
    prepareFiles([new File(["a".repeat(maxBytes)], "x.txt")], [photo]),
  ).rejects.toThrow("fileLimit");
});

test("inline chips follow the caret, renumber after deletion and do not leave stale file references", async () => {
  const [image, code] = await prepareFiles([png(), txt()], []);
  let draft = insertFiles(
    { ...blankDraft, text: "a文b" },
    { start: 1, end: 2 },
    [code],
  );
  draft = insertFiles(draft, { start: 1, end: 1 }, [image]);
  expect(draft.files).toEqual([image, code]);
  expect(messageText(draft)).toBe("a[Image #1][File #2]b");
  expect(messageText(removeFile(draft, 0))).toBe("a[File #1]b");
  const third = await prepareFile(png());
  const replacement = insertFiles(draft, { start: 1, end: 3 }, [third]);
  expect(replacement.files).toEqual([third]);
  expect(messageText(replacement)).toBe("a[Image #1]b");
  const edited = editFiles(draft, `${inlineFile}ok${inlineFile}${inlineFile}`, [
    code.id,
    code.id,
    "missing",
  ]);
  expect(edited.files).toEqual([code]);
  expect(messageText(edited)).toBe("[File #1]ok");
  expect(
    canSend({ ...edited, text: "a".repeat(4090) + inlineFile }, true),
  ).toBe(false);
  expect(removeFile(edited, 0).text).toBe("ok");
  expect(
    messageText(insertFiles(blankDraft, { start: 0, end: 0 }, [image])),
  ).toBe("");
});

test("a screenshot-only first turn pins the project, uploads to its host, then sends one provider request", async () => {
  const image = await prepareFile(png());
  const draft = insertFiles(blankDraft, { start: 0, end: 0 }, [image]);
  let uploadId: Json = null;
  const calls: Action[] = [];
  const dispatch: Dispatch = async (node, action): Promise<Json> => {
    expect(node).toBe(target.nodeId);
    calls.push(action);
    const payload = action.payload;
    if (!isObject(payload)) throw Error();
    if (action.action === "create") return { id: target.id };
    if (action.action === "upload") {
      uploadId = payload.uploadId;
      expect(payload.data).toBe(pixel);
      return { offset: image.size };
    }
    return {
      id: 1,
      text: "",
      attachments: [
        {
          id: uploadId,
          name: image.name,
          mimeType: image.mimeType,
          size: image.size,
        },
      ],
    };
  };
  const created = mock(() => {});
  expect(canSend(draft, true)).toBe(true);
  expect(
    await submitDraft(
      dispatch,
      "mac",
      null,
      draft,
      created,
      {
        mode: "send",
        action: (id, text) => ({
          plugin: "providers",
          action: "send",
          payload: { id, text, provider: "test" },
        }),
      },
      "project-1",
    ),
  ).toBe(blankDraft);
  expect(created).toHaveBeenCalledWith(target);
  expect(calls.map((c) => c.action)).toEqual(["create", "upload", "send"]);
  expect(calls[0].payload).toEqual({
    title: "shot.png",
    projectId: "project-1",
  });
  expect(calls[2]).toEqual({
    plugin: "providers",
    action: "send",
    payload: { id: "42", text: "", provider: "test", attachments: [uploadId] },
  });
  expect(uploadId).not.toBe(image.id);
});

test("incomplete uploads are retryable, missing send receipts are ambiguous and steering cannot lose files", async () => {
  const draft = insertFiles(
    { ...blankDraft, text: "hello" },
    { start: 5, end: 5 },
    [await prepareFile(png())],
  );
  const badUpload = mock(async () => ({ offset: 0 }));
  const interrupted = await submitDraft(
    badUpload,
    "mac",
    target,
    draft,
    () => {},
  );
  expect(interrupted.status).toBe("uploadFailed");
  expect(canSend(interrupted, true)).toBe(true);
  expect(interrupted.files).toBe(draft.files);
  expect(badUpload).toHaveBeenCalledTimes(1);
  const lost = mock(
    async (_node: string, action: Action): Promise<Json> =>
      action.action === "upload"
        ? { offset: draft.files?.[0].size ?? 0 }
        : { id: 1, text: messageText(draft), attachments: [] },
  );
  const uncertain = await submitDraft(
    lost,
    "mac",
    target,
    interrupted,
    () => {},
  );
  expect(uncertain.status).toBe("unknownSend");
  expect(canSend(uncertain, true)).toBe(false);
  await submitDraft(lost, "mac", target, uncertain, () => {});
  expect(
    await steerDraft(lost, "mac", draft, () => {
      throw Error("unexpected steering");
    }),
  ).toBe(draft);
  expect(lost).toHaveBeenCalledTimes(2);
});

test("chunks round trip across relay limits and aborted reads never request more data", async () => {
  const file = await prepareFile(
    new File(["q".repeat(chunkBytes * 2 + 9)], "test.txt"),
  );
  const pieces = new Map<number, string>();
  const upload: Dispatch = async (_, action) => {
    const p = action.payload;
    if (
      !isObject(p) ||
      typeof p.offset !== "number" ||
      typeof p.data !== "string"
    )
      throw Error();
    pieces.set(p.offset, p.data);
    expect(p.data.length).toBeLessThanOrEqual((chunkBytes / 3) * 4);
    return { offset: p.offset + atob(p.data).length };
  };
  const action = { plugin: "chats", action: "send", payload: { id: "42" } };
  await uploadAttachments(upload, "mac", "42", action, [file]);
  expect([...pieces.keys()]).toEqual([0, chunkBytes, 2 * chunkBytes]);
  const get: Dispatch = async (node, request) => {
    expect(node).toBe("mac");
    const p = request.payload;
    if (!isObject(p) || typeof p.offset !== "number") throw Error();
    expect(p).toMatchObject({ attachmentId: file.id, id: "42", messageId: 5 });
    return { data: pieces.get(p.offset) ?? "" };
  };
  const received = await downloadAttachment(get, "mac", "42", 5, file);
  expect(Buffer.compare(received.bytes, file.bytes)).toBe(0);
  const controller = new AbortController();
  const stop = mock(async () => {
    controller.abort();
    return { data: pieces.get(0) ?? "" };
  });
  await expect(
    downloadAttachment(stop, "mac", "42", 5, file, controller.signal),
  ).rejects.toThrow();
  expect(stop).toHaveBeenCalledTimes(1);
  await expect(
    downloadAttachment(
      async () => ({ data: encodeChunk(new Uint8Array([1])) }),
      "mac",
      "42",
      5,
      file,
    ),
  ).rejects.toThrow("Invalid file chunk");
});

test("message pages validate declared files and previews render only text and associated labels", () => {
  const image = { id: "a", size: 5, mimeType: "image/png", name: "img.png" };
  for (const value of [
    [image, image],
    [{ ...image, mimeType: "image/svg+xml" }],
    [{ ...image, size: maxBytes + 1 }],
    null,
  ])
    expect(() => readAttachments(value)).toThrow();
  const result = readPage({
    hasMore: false,
    messages: [
      {
        id: 1,
        text: "[Image #1] <unsafe> [Image #2]",
        attachments: [image],
        createdAt: 1,
      },
    ],
  });
  const html = renderToStaticMarkup(
    <AnnotatedText entry={result.messages[0]} />,
  );
  expect(html).toContain('title="img.png"');
  expect(html).toContain("&lt;unsafe&gt;");
  expect(html).toContain("[Image #2]");
});

test("preview requests leave space for actions and a failed preview does not poison the queue", async () => {
  const dispatch = mock(async () => null);
  const events: string[] = [];
  const first = queuedDownload(dispatch, async () => {
    events.push("first");
    await Promise.resolve();
    events.push("failed");
    throw Error("offline");
  });
  const second = queuedDownload(dispatch, async () => {
    events.push("second");
  });
  await expect(first).rejects.toThrow("offline");
  await second;
  expect(events).toEqual(["first", "failed", "second"]);
});
