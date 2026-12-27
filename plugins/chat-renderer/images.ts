import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import type { ChatService, Turn } from "@inf.codes/plugin-sdk/chat";
import { chunkBytes } from "../chats/attachments";

export type ImageSource = {
  action: ChatService["action"];
  dispatch: Dispatch;
  nodeId: string;
  chatId: string;
  turnId: string;
  status: Turn["status"];
  online: boolean;
};

// Cards and links observe the same result, including a failed read. A
// transcript full of links must not turn a single failed RPC into retries.
export class ReplyImages {
  private readonly results = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  get(id: string) {
    return this.results.get(id);
  }

  set(id: string, value: string | null | undefined) {
    if (value === undefined) this.results.delete(id);
    else this.results.set(id, value);
    for (const notify of this.listeners) notify();
  }
}

export type ReplyImageSource = ImageSource & { originals: ReplyImages };

type Raster = {
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  size: number;
};

export type Generation = {
  id: string;
  prompt?: string;
} & (
  | { status: "completed"; raster: Raster }
  | {
      status:
        | "queued"
        | "generating"
        | "refining"
        | "cancelled"
        | "failed"
        | "unavailable";
    }
);

function positive(value: Json | undefined, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= max
  );
}

export function generation(row: Json): Generation | undefined {
  if (
    !isObject(row) ||
    row.kind !== "imageGeneration" ||
    typeof row.id !== "string" ||
    !/^image-[1-8]$/.test(row.id)
  )
    return;
  const { id, status, mimeType, width, height, size } = row;
  const prompt =
    typeof row.prompt === "string" && row.prompt.length <= 256
      ? row.prompt.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "").trim() ||
        undefined
      : undefined;
  switch (status) {
    case "completed":
      if (
        (mimeType === "image/png" ||
          mimeType === "image/jpeg" ||
          mimeType === "image/webp") &&
        positive(width, 4096) &&
        positive(height, 4096) &&
        positive(size, 8 * 1024 * 1024)
      )
        return {
          id,
          status,
          prompt,
          raster: { mimeType, width, height, size },
        };
      return { id, prompt, status: "unavailable" };
    case "queued":
    case "generating":
    case "refining":
    case "cancelled":
    case "failed":
    case "unavailable":
      return { id, status, prompt };
  }
}

// Never follow provider-supplied paths or URLs, even in old transcripts.
function signature(mime: string, head: string, tail: string) {
  if (mime === "image/png") {
    if (
      head.length < 24 ||
      !head.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR") ||
      !tail.endsWith("IEND\xaeB\x60\x82")
    )
      return;
    const dimension = (offset: number) =>
      Array.from(head.slice(offset, offset + 4)).reduce(
        (n, c) => n * 256 + c.charCodeAt(0),
        0,
      );
    const width = dimension(16);
    const height = dimension(20);
    if (positive(width, 4096) && positive(height, 4096))
      return { width, height };
  }
  if (
    (mime === "image/jpeg" &&
      head.length > 16 &&
      head.startsWith("\xff\xd8\xff") &&
      tail.endsWith("\xff\xd9")) ||
    (mime === "image/webp" &&
      head.length > 24 &&
      head.startsWith("RIFF") &&
      head.slice(8, 15) === "WEBPVP8")
  )
    return { width: undefined, height: undefined };
}

export function inlineRaster(data: Json | undefined) {
  if (typeof data !== "string" || data.length > 24 * 1024 + 32) return;
  const match =
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      data,
    );
  if (!match || match[2].length % 4 !== 0) return;
  try {
    const bytes = atob(match[2]);
    const dimensions = signature(match[1], bytes, bytes);
    if (dimensions) return { src: data, ...dimensions };
  } catch {
    return;
  }
}

export async function readImage(
  source: Pick<
    ImageSource,
    "action" | "dispatch" | "nodeId" | "chatId" | "turnId"
  >,
  imageId: string,
  raster: Raster,
  signal: AbortSignal,
) {
  const { action, dispatch, nodeId, chatId, turnId } = source;
  const { size, mimeType, width, height } = raster;
  // Every full transport chunk is divisible by three. Validate one chunk
  // at a time and join the base64 directly without re-encoding a large file.
  const chunks: string[] = [];
  let head = "";
  let tail = "";
  for (let offset = 0; offset < size; offset += chunkBytes) {
    signal.throwIfAborted();
    const response = await dispatch(
      nodeId,
      action("image", { id: chatId, turnId, imageId, offset }),
    );
    signal.throwIfAborted();
    const expected = Math.min(chunkBytes, size - offset);
    if (
      !isObject(response) ||
      typeof response.data !== "string" ||
      response.data.length !== 4 * Math.ceil(expected / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(response.data)
    )
      throw Error("Invalid image response");
    const bytes = atob(response.data);
    if (bytes.length !== expected) throw Error("Invalid image chunk");
    if (offset === 0) head = bytes.slice(0, 32);
    tail = (tail + bytes.slice(-8)).slice(-8);
    chunks.push(response.data);
  }
  const header = signature(mimeType, head, tail);
  if (
    !header ||
    (header.width && (header.width !== width || header.height !== height))
  )
    throw Error("Invalid image format");
  return `data:${mimeType};base64,${chunks.join("")}`;
}
