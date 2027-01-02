export type EncodedAttachment = {
  name: string;
  mime: "text/plain" | "image/png" | "image/jpeg" | "image/webp";
  data: string;
};
// Keep large files as immutable Blobs until a preview or a single transfer
// part needs them. Never concatenate all 16 base64 payloads in the WebView.
export type Attachment =
  EncodedAttachment | (Omit<EncodedAttachment, "data"> & { blob: Blob });
const maxFiles = 16;
export const maxBytes = 35 * 1024 * 1024;
const inlineBytes = 2 * 1024 * 1024;
export const chunkBytes = 3 * 256 * 1024;
const maxText = 4096;
export const lengthOf = (text: string) => Array.from(text).length;
const tooLarge = "Each file can be up to 35 MB.";
const tooMany = "Attach up to 16 files at a time.";
const unsupported = "Choose a PNG, JPEG, WebP or UTF-8 text file.";
const unreadable = "Couldn't read the selected file.";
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

export function insertTextFile(
  text: string,
  name: string,
  body: string,
): string | undefined {
  if (!body.trim() || body.includes("\0")) return;
  const filename = name.replace(/[\p{Cc}\p{Cf}`]/gu, " ").trim();
  const fence = "`".repeat(
    Math.max(
      3,
      ...Array.from(body.matchAll(/`+/g), ([tick]) => tick.length + 1),
    ),
  );
  const next = [text, [filename, fence, body, fence].join("\n")]
    .filter(Boolean)
    .join("\n\n");
  return lengthOf(next) <= maxText ? next : undefined;
}

function bitmap(
  bytes: Uint8Array,
  tailBytes = bytes,
  length = bytes.length,
): Attachment["mime"] | undefined {
  // Match the envelope checks on the receiving computer before creating a
  // chat or uploading a partial file. Browsers can report an empty MIME type.
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  const tail = String.fromCharCode(...tailBytes.subarray(-8));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    header.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR") &&
    length >= 45 &&
    view.getUint32(16) &&
    view.getUint32(20) &&
    tail === "IEND\xaeB\x60\x82"
  )
    return "image/png";
  if (
    length > 16 &&
    header.startsWith("\xff\xd8\xff") &&
    tail.endsWith("\xff\xd9")
  )
    return "image/jpeg";
  if (
    length >= 20 &&
    header.startsWith("RIFF") &&
    view.getUint32(4, true) === length - 8 &&
    /^WEBPVP8[ LX]$/.test(header.slice(8))
  )
    return "image/webp";
}

const compressed = new WeakSet<Attachment>();
// Local previews never become part of the RPC payload or the saved draft.
const previews = new WeakMap<Attachment, string | undefined>();
const maxPreviewLength = 128_000;
export function imagePreview(file: Attachment) {
  if (file.mime === "text/plain") return;
  if ("blob" in file) return previews.get(file);
  return previews.get(file) ?? `data:${file.mime};base64,${file.data}`;
}

export function sentPreview(file: Attachment) {
  if ("data" in file && file.data.length > maxPreviewLength)
    return previews.get(file);
  return imagePreview(file);
}

export async function preparePreview(file: Attachment, source?: Blob) {
  if (
    file.mime === "text/plain" ||
    previews.has(file) ||
    ("data" in file && file.data.length <= maxPreviewLength)
  )
    return false;
  const blob = "blob" in file ? file.blob : source;
  if (!blob) return false;
  const url = await thumbnail(blob).catch(() => undefined);
  previews.set(file, url);
  return !!url;
}

export function resized(file: Attachment) {
  return compressed.has(file);
}

async function resize(file: File) {
  if (!("createImageBitmap" in globalThis)) throw Error(unsupported);
  const source = await createImageBitmap(file).catch(() => {
    throw Error(unsupported);
  });
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw Error(unreadable);
    // Preserve screenshot text first. Reduce dimensions only if a high quality
    // JPEG at the original size would exceed the file size limit.
    let scale = Math.min(1, 4096 / Math.max(source.width, source.height));
    for (let i = 0; i < 6; i++) {
      canvas.width = Math.max(1, Math.floor(source.width * scale));
      canvas.height = Math.max(1, Math.floor(source.height * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const result = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.9),
      );
      if (!result) throw Error(unreadable);
      if (result.size <= maxBytes)
        return new Uint8Array(await result.arrayBuffer());
      scale *= Math.min(0.86, 0.93 * Math.sqrt(maxBytes / result.size));
      if (scale < 0.1) break;
    }
    throw Error(tooLarge);
  } finally {
    source.close();
  }
}

export function base64(bytes: Uint8Array) {
  if ("toBase64" in bytes && typeof bytes.toBase64 === "function")
    return bytes.toBase64() as string;
  // Older WebViews don't implement Uint8Array.toBase64. Use complete
  // triples so concatenating independently encoded slices has no padding.
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 12288)
    parts.push(
      btoa(String.fromCharCode(...bytes.subarray(offset, offset + 12288))),
    );
  return parts.join("");
}

async function thumbnail(blob: Blob) {
  if (!("createImageBitmap" in globalThis)) return;
  const image = await createImageBitmap(blob, { resizeWidth: 144 }).catch(
    () => undefined,
  );
  if (!image) return;
  try {
    const canvas = document.createElement("canvas");
    const factor = Math.min(1, 144 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * factor));
    canvas.height = Math.max(1, Math.round(image.height * factor));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}

export async function materialize(
  file: Attachment,
): Promise<EncodedAttachment> {
  if ("data" in file) return file;
  return {
    name: file.name,
    mime: file.mime,
    data: base64(new Uint8Array(await file.blob.arrayBuffer())),
  };
}

async function readBytes(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

export async function prepareFile(file: File): Promise<Attachment> {
  if (!file.size) throw Error("The selected file is empty.");
  if (file.size > maxBytes) throw Error(tooLarge);
  // A phone can import 16 large photos while recording. Inspect the envelope
  // without loading the entire photo or turning it into a data URL.
  let bytes = file.size <= inlineBytes ? await readBytes(file) : undefined;
  let mime = bytes
    ? bitmap(bytes)
    : bitmap(
        await readBytes(file.slice(0, 24)),
        await readBytes(file.slice(-8)),
        file.size,
      );
  let name = fileName(file.name);
  let converted = false;
  if (!mime && /^image\/hei[cf]$/i.test(file.type)) {
    bytes = await resize(file);
    converted = true;
    name = fileName(`${name.replace(/\.[^.]+$/, "")}.jpg`);
    mime = "image/jpeg";
  }
  if (!mime) {
    if (
      /^(image|audio|video)\//.test(file.type) ||
      file.type === "application/pdf"
    )
      throw Error(unsupported);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (let start = 0; start < file.size; start += chunkBytes) {
      const end = Math.min(file.size, start + chunkBytes);
      const part = bytes
        ? bytes.subarray(start, end)
        : await readBytes(file.slice(start, end));
      if (part.includes(0)) throw Error(unsupported);
      try {
        decoder.decode(part, { stream: end < file.size });
      } catch {
        throw Error(unsupported);
      }
    }
    mime = "text/plain";
  }
  const blob =
    converted && bytes
      ? new Blob([bytes], { type: mime })
      : file.type === mime
        ? file
        : file.slice(0, file.size, mime);
  const result: Attachment =
    bytes && bytes.length <= inlineBytes
      ? { name, mime, data: base64(bytes) }
      : { name, mime, blob };
  await preparePreview(result, blob);
  if (converted) compressed.add(result);
  return result;
}

export function size(file: Attachment) {
  if ("blob" in file) return file.blob.size;
  return (
    (file.data.length * 3) / 4 -
    (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0)
  );
}
export function remainingBytes(files: Attachment[]) {
  return files.length >= maxFiles ? 0 : maxBytes;
}
export function check(files: Attachment[], text: string) {
  if (lengthOf(text) > maxText)
    throw Error("Keep the message within 4,096 characters.");
  if (files.length > maxFiles) throw Error(tooMany);
  if (files.some((file) => size(file) > maxBytes)) throw Error(tooLarge);
}

// An attachment supplied by another view or restored after a reload hasn't
// necessarily passed through the local file picker.
export function checkIncoming(files: Attachment[]) {
  if (!Array.isArray(files)) throw Error(unreadable);
  if (files.length > maxFiles) throw Error(tooMany);
  for (const file of files) {
    if (
      !file ||
      typeof file.name !== "string" ||
      !file.name.trim() ||
      !["text/plain", "image/png", "image/jpeg", "image/webp"].includes(
        file.mime,
      )
    ) {
      throw Error(unreadable);
    }
    if ("blob" in file) {
      if (
        !(file.blob instanceof Blob) ||
        !file.blob.size ||
        file.blob.type !== file.mime ||
        "data" in file
      )
        throw Error(unreadable);
      if (file.blob.size > maxBytes) throw Error(tooLarge);
      continue;
    }
    if (typeof file.data !== "string" || !file.data.length)
      throw Error(unreadable);
    if (size(file) > maxBytes) throw Error(tooLarge);
    try {
      for (let offset = 0; offset < file.data.length; offset += 1048576) {
        const part = file.data.slice(offset, offset + 1048576);
        if (
          part.length % 4 ||
          (offset + part.length < file.data.length && part.includes("="))
        )
          throw Error(unreadable);
        atob(part);
      }
    } catch {
      throw Error(unreadable);
    }
  }
}
export function caption(file: Attachment, number: number) {
  return `[${file.mime === "text/plain" ? "File" : "Image"} #${number}]`;
}
export function renumber(text: string, offset: number, removed?: number) {
  return text.replace(/\[(File|Image) #(\d+)\]/g, (raw, type, n) => {
    const index = Number(n);
    if (removed === index) return "";
    if (removed !== undefined && removed > index) return raw;
    return `[${type} #${index + offset}]`;
  });
}
export function contents(file: EncodedAttachment) {
  const raw = atob(file.data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
export async function prepareFiles(
  files: File[],
  existing: readonly Attachment[],
) {
  if (existing.length + files.length > maxFiles) throw Error(tooMany);
  if (files.some((file) => file.size > maxBytes)) throw Error(tooLarge);
  const added: Attachment[] = [];
  // Process sequentially so only one image needs decoding at a time.
  for (const file of files) added.push(await prepareFile(file));
  return added;
}

export function droppedFiles(data: DataTransfer | null) {
  if (!data) return [];
  const files = Array.from(data.files);
  if (files.length) return files;
  return Array.from(data.items).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}
