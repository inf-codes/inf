import { expect, mock, test } from "bun:test";
import { i18n } from "@inf.codes/i18n";
import type { Action, Json } from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { chunkBytes, encodeChunk } from "../chats/attachments";
import { projectActivities, TurnActivity, unmatchedTools } from "./activity";
import { generation, type ImageSource, readImage } from "./images";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const raster = {
  width: 1,
  height: 1,
  mimeType: "image/png",
  size: 68,
} as const;
const call = { kind: "imageGeneration", id: "image-1", status: "generating" };
const complete = { ...call, status: "completed", ...raster };

function source(dispatch: ImageSource["dispatch"]): ImageSource {
  return {
    action: (action, payload) => ({ plugin: "adapter", action, payload }),
    dispatch,
    nodeId: "node",
    chatId: "chat",
    turnId: "turn",
    status: "running",
    online: true,
  };
}

test("one card per generation keeps invocation order while concurrent calls complete", () => {
  const second = { ...call, id: "image-2" };
  const rows = [call, second, { ...second, status: "failed" }, complete];
  const { blocks } = projectActivities(rows);
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toMatchObject({
    kind: "imageGeneration",
    value: { id: call.id, status: "completed", raster },
  });
  expect(blocks[1]).toMatchObject({
    kind: "imageGeneration",
    value: { id: second.id, status: "failed" },
  });
  const tool = { name: "imageGeneration", status: "running", id: call.id };
  const other = { ...tool, id: "another" };
  expect(unmatchedTools([tool, other], rows)).toEqual([other]);
  expect(unmatchedTools([tool], [{ ...call, status: "unknown" }])).toEqual([
    tool,
  ]);
});

test("only typed metadata can start a read, with no external URL, path or embedded bytes", () => {
  for (const id of ["", "image-0", "image-9", "../file", "image-1/"]) {
    expect(generation({ ...complete, id })).toBeUndefined();
  }
  for (const invalid of [
    { mimeType: "image/svg+xml" },
    { size: 0 },
    { size: 8 * 1024 * 1024 + 1 },
    { width: 4097 },
    { height: 0 },
    { width: 1.5 },
  ])
    expect(generation({ ...complete, ...invalid })?.status).toBe("unavailable");
  const data = {
    ...complete,
    url: "https://example.test/hidden",
    path: "/hidden",
    image: png,
  };
  expect(generation(data)).toEqual({
    id: "image-1",
    status: "completed",
    raster,
  });
});

test("waiting, completion, offline and terminal states never resubmit or spin on old turns", () => {
  const dispatch = mock(async () => null);
  const render = (row: Json, changes: Partial<ImageSource> = {}) =>
    renderToStaticMarkup(
      <TurnActivity
        activities={[row]}
        busy
        imageSource={{ ...source(dispatch), ...changes }}
      />,
    );
  const label = (key: string) => i18n.t(key, { ns: "provider-activity" });
  for (const status of ["queued", "generating", "refining"]) {
    const html = render({ ...call, status });
    expect(html).toContain(`data-state="${status}"`);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("1024");
  }
  expect(render(complete)).toContain(label("loadingImage"));
  expect(render(complete, { online: false })).toContain(label("imageOffline"));
  expect(render(call, { status: "cancelled" })).toContain(
    label("imageCancelled"),
  );
  expect(render(call, { status: "failed" })).toContain(label("imageFailed"));
  for (const status of ["interrupted", "completed"] as const) {
    expect(render(call, { status })).toContain(label("imageUnavailable"));
    expect(render(call, { status })).not.toContain("canvas");
  }
  expect(dispatch).not.toHaveBeenCalled();
});

test("chunk reads are scoped, byte exact and cancellable even at a split end marker", async () => {
  const bytes = new Uint8Array(chunkBytes + 1);
  const fixture = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  bytes.set(fixture);
  bytes.set(fixture.slice(-8), bytes.length - 8);
  const file = { ...raster, size: bytes.length };
  const controller = new AbortController();
  const calls: Action[] = [];
  const adapter = source(async (node, action) => {
    expect(node).toBe("node");
    const offset = calls.length * chunkBytes;
    calls.push(action);
    return { data: encodeChunk(bytes.slice(offset, offset + chunkBytes)) };
  });
  expect(await readImage(adapter, call.id, file, controller.signal)).toBe(
    `data:image/png;base64,${encodeChunk(bytes)}`,
  );
  expect(calls).toEqual(
    [0, chunkBytes].map((offset) => ({
      plugin: "adapter",
      action: "image",
      payload: { id: "chat", turnId: "turn", imageId: "image-1", offset },
    })),
  );
  const abort = mock(async () => {
    controller.abort();
    return { data: encodeChunk(bytes.slice(0, chunkBytes)) };
  });
  await expect(
    readImage(source(abort), call.id, file, controller.signal),
  ).rejects.toThrow();
  expect(abort).toHaveBeenCalledTimes(1);
});

test("reject truncated, oversized, mislabeled and inconsistent media before decode", async () => {
  const signal = new AbortController().signal;
  for (const data of [
    "",
    png.slice(0, -4),
    `${png}AAAA`,
    "!".repeat(png.length),
  ]) {
    await expect(
      readImage(
        source(async () => ({ data })),
        call.id,
        raster,
        signal,
      ),
    ).rejects.toThrow();
  }
  const adapter = source(async () => ({ data: png }));
  for (const change of [
    { width: 2 },
    { height: 2 },
    { mimeType: "image/jpeg" as const },
  ]) {
    await expect(
      readImage(adapter, call.id, { ...raster, ...change }, signal),
    ).rejects.toThrow();
  }
});
