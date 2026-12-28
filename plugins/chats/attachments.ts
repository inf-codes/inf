import {
  type Action,
  type Dispatch,
  isObject,
  type Json,
} from "@inf.codes/plugin-sdk";

// Each encoded chunk, including the JSON envelope, fits in a single relay request.
export const chunkBytes = 384 * 1024;
export const maxBytes = 1_800_000;
export const maxFiles = 16;

export const fileTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/plain",
] as const;
export type FileType = (typeof fileTypes)[number];
export type Attachment = {
  id: string;
  name: string;
  mimeType: FileType;
  size: number;
};
export type LocalFile = Attachment & {
  bytes: Uint8Array;
  resized?: boolean;
  /** Draft-only scope. A rendered copy belongs to its source project but has no file on disk. */
  project?: { nodeId: string; projectId: string; path?: string };
};

export function fileScopeMismatch(
  files: readonly LocalFile[] | undefined,
  nodeId: string,
  projectId?: string,
) {
  return files?.some(
    ({ project }) =>
      project && (project.nodeId !== nodeId || project.projectId !== projectId),
  );
}

// An editing token is one UTF-16 unit, just like an inline node in the editor.
// Convert it to a stable, legible reference for remote users and their agent.
export const inlineFile = "\uFFFC";
export function messageText({
  text,
  files,
}: {
  text: string;
  files?: readonly Pick<LocalFile, "mimeType">[];
}) {
  if (!files?.length) return text;
  if (!text.replaceAll(inlineFile, "").trim()) return "";
  let index = 0;
  return text.replaceAll(inlineFile, () => {
    const file = files[index++];
    if (!file) return "";
    return (
      "[" +
      (file.mimeType === "text/plain" ? "File" : "Image") +
      " #" +
      index +
      "]"
    );
  });
}

export function fileName(name: string) {
  const clean = name.replace(/[\\/:\p{Cc}\p{Cf}]/gu, "_").trim();
  if (!clean || clean === "." || clean === "..") return "file";
  const encoder = new TextEncoder();
  if (encoder.encode(clean).length <= 255) return clean;
  const extension = /\.[a-zA-Z0-9]{1,12}$/u.exec(clean)?.[0] ?? "";
  let prefix = "",
    length = extension.length;
  for (const char of clean) {
    length += encoder.encode(char).length;
    if (length > 255) break;
    prefix += char;
  }
  return prefix + extension;
}

export function readAttachments(value: Json | undefined): Attachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxFiles)
    throw Error("Invalid attachments");
  const ids = new Set<string>();
  let total = 0;
  return value.map((item) => {
    if (
      !isObject(item) ||
      typeof item.id !== "string" ||
      !item.id ||
      item.id.length > 128 ||
      ids.has(item.id) ||
      typeof item.name !== "string" ||
      !item.name ||
      item.name.length > 255 ||
      typeof item.size !== "number" ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0
    )
      throw Error("Invalid file");
    const mimeType = fileTypes.find((type) => item.mimeType === type);
    total += item.size;
    if (!mimeType || total > maxBytes) throw Error("Invalid file type or size");
    ids.add(item.id);
    return {
      id: item.id,
      name: fileName(item.name),
      size: item.size,
      mimeType,
    };
  });
}

export function encodeChunk(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x4000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  return btoa(binary);
}

export function imageUrl(file: LocalFile) {
  if (file.mimeType === "text/plain") return;
  return `data:${file.mimeType};base64,${encodeChunk(file.bytes)}`;
}

export async function uploadAttachments(
  dispatch: Dispatch,
  nodeId: string,
  id: string,
  action: Action,
  files: readonly LocalFile[],
) {
  if (!files.length) return action;
  if (
    !isObject(action.payload) ||
    files.length > maxFiles ||
    files.reduce((total, file) => total + file.size, 0) > maxBytes
  )
    throw Error("Invalid attachments");
  const attachments: string[] = [];
  for (const file of files) {
    const { size, mimeType, name, bytes } = file;
    if (size !== bytes.length) throw Error("File size changed");
    const uploadId = crypto.randomUUID();
    let offset = 0;
    do {
      const end = Math.min(offset + chunkBytes, size);
      const ack = await dispatch(nodeId, {
        plugin: "chats",
        action: "upload",
        payload: {
          id,
          uploadId,
          name,
          mimeType,
          size,
          offset,
          data: encodeChunk(bytes.subarray(offset, end)),
        },
      });
      if (!isObject(ack) || ack.offset !== end)
        throw Error("Incomplete upload");
      offset = end;
    } while (offset < size);
    attachments.push(uploadId);
  }
  return { ...action, payload: { ...action.payload, attachments } };
}

export async function downloadAttachment(
  dispatch: Dispatch,
  nodeId: string,
  id: string,
  messageId: number,
  item: Attachment,
  signal?: AbortSignal,
): Promise<LocalFile> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(item.size) || item.size < 0 || item.size > maxBytes)
    throw Error("Invalid size");
  const bytes = new Uint8Array(item.size);
  for (let offset = 0; offset < item.size; ) {
    signal?.throwIfAborted();
    const response = await dispatch(nodeId, {
      plugin: "chats",
      action: "attachment",
      payload: { id, messageId, attachmentId: item.id, offset },
    });
    signal?.throwIfAborted();
    if (
      !isObject(response) ||
      typeof response.data !== "string" ||
      response.data.length > (chunkBytes * 4) / 3
    )
      throw Error("Invalid response");
    const binary = atob(response.data);
    if (binary.length !== Math.min(chunkBytes, item.size - offset))
      throw Error("Invalid file chunk");
    for (let i = 0; i < binary.length; i++)
      bytes[offset + i] = binary.charCodeAt(i);
    offset += binary.length;
  }
  return { ...item, bytes };
}
