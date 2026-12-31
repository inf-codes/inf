export type Attachment = {
  name: string;
  mime: "text/plain" | "image/png" | "image/jpeg" | "image/webp";
  data: string;
};
const maxFiles = 16;
const maxBytes = 1_800_000;
const maxText = 4096;
export const lengthOf = (text: string) => Array.from(text).length;
const tooLarge = "Attach up to 16 files, 1.8 MB in total.";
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

function bitmap(bytes: Uint8Array): Attachment["mime"] | undefined {
  // Match the envelope checks on the receiving computer before creating a
  // chat or uploading a partial file. Browsers can report an empty MIME type.
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  const tail = String.fromCharCode(...bytes.subarray(-8));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    header.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR") &&
    bytes.length >= 45 &&
    view.getUint32(16) &&
    view.getUint32(20) &&
    tail === "IEND\xaeB\x60\x82"
  )
    return "image/png";
  if (
    bytes.length > 16 &&
    header.startsWith("\xff\xd8\xff") &&
    tail.endsWith("\xff\xd9")
  )
    return "image/jpeg";
  if (
    bytes.length >= 20 &&
    header.startsWith("RIFF") &&
    view.getUint32(4, true) === bytes.length - 8 &&
    /^WEBPVP8[ LX]$/.test(header.slice(8))
  )
    return "image/webp";
}

const maxInputBytes = 32 * 1024 * 1024;
const compressed = new WeakSet<Attachment>();
export function resized(file: Attachment) {
  return compressed.has(file);
}

async function resize(file: File, budget: number) {
  if (!("createImageBitmap" in globalThis)) throw Error(unsupported);
  const source = await createImageBitmap(file).catch(() => {
    throw Error(unsupported);
  });
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw Error(unreadable);
    // Preserve screenshot text first. Reduce dimensions only if a high quality
    // JPEG at the original size would exceed the per-message budget.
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
      if (result.size <= budget)
        return new Uint8Array(await result.arrayBuffer());
      scale *= Math.min(0.86, 0.93 * Math.sqrt(budget / result.size));
      if (scale < 0.1) break;
    }
    throw Error(tooLarge);
  } finally {
    source.close();
  }
}

export async function prepareFile(
  file: File,
  budget = maxBytes,
): Promise<Attachment> {
  if (!file.size) throw Error("The selected file is empty.");
  if (file.size > maxInputBytes || budget < 0) throw Error(tooLarge);
  const raw = new Uint8Array(await file.arrayBuffer());
  let name = fileName(file.name);
  let bytes: Uint8Array = raw;
  let mimeType = bitmap(raw);
  if (mimeType || /^image\/hei[cf]$/i.test(file.type)) {
    if (!mimeType || file.size > budget) {
      if (budget < 1024) throw Error(tooLarge);
      bytes = await resize(file, budget);
      name = fileName(`${name.replace(/\.[^.]+$/, "")}.jpg`);
      mimeType = "image/jpeg";
    }
  } else {
    if (
      file.type.startsWith("image/") ||
      /^(audio|video)\//.test(file.type) ||
      file.type === "application/pdf"
    )
      throw Error(unsupported);
    if (file.size > budget) throw Error(tooLarge);
    if (bytes.includes(0)) throw Error(unsupported);
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw Error(unsupported);
    }
    mimeType = "text/plain";
  }

  let encoded = "";
  for (let n = 0; n < bytes.length; n += 8192)
    encoded += String.fromCharCode(...bytes.subarray(n, n + 8192));
  const result = { name, mime: mimeType, data: btoa(encoded) };
  if (bytes !== raw) compressed.add(result);
  return result;
}
export function size(file: Attachment) {
  return (
    (file.data.length * 3) / 4 -
    (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0)
  );
}
export function remainingBytes(files: Attachment[]) {
  if (files.length >= maxFiles) return 0;
  return Math.max(
    0,
    maxBytes - files.reduce((total, file) => total + size(file), 0),
  );
}
export function check(files: Attachment[], text: string) {
  if (lengthOf(text) > maxText)
    throw Error("Keep the message within 4,096 characters.");
  if (
    files.length > maxFiles ||
    files.reduce((total, file) => total + size(file), 0) > maxBytes
  )
    throw Error(tooLarge);
}

// An attachment supplied by another view or restored after a reload hasn't
// necessarily passed through the local file picker.
export function checkIncoming(files: Attachment[]) {
  if (!Array.isArray(files)) throw Error(unreadable);
  if (files.length > maxFiles) throw Error(tooLarge);
  let bytes = 0;
  for (const file of files) {
    if (
      !file ||
      typeof file.name !== "string" ||
      !file.name.trim() ||
      typeof file.data !== "string" ||
      !file.data.length ||
      !["text/plain", "image/png", "image/jpeg", "image/webp"].includes(
        file.mime,
      )
    ) {
      throw Error(unreadable);
    }
    bytes += size(file);
    if (bytes > maxBytes) throw Error(tooLarge);
    try {
      atob(file.data);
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
export function contents(file: Attachment) {
  return new TextDecoder().decode(
    Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)),
  );
}
export async function prepareFiles(
  files: File[],
  existing: readonly Attachment[],
) {
  if (existing.length + files.length > maxFiles) throw Error(tooLarge);
  let remaining = maxBytes - existing.reduce((n, file) => n + size(file), 0);
  const added: Attachment[] = [];
  // Process sequentially to bound the number of decoded screenshots in memory.
  const fixedBytes = files.reduce(
    (total, file) =>
      file.type.startsWith("image/") ? total : total + file.size,
    0,
  );
  let fixed = fixedBytes;
  let left = files.reduce((sum, file) => sum + file.size, 0) - fixed;
  if (fixed > remaining && files.every((file) => !!file.type))
    throw Error(tooLarge);
  for (const file of files) {
    const image = file.type.startsWith("image/");
    const budget =
      image && left > remaining - fixed
        ? Math.max(0, Math.floor(((remaining - fixed) * file.size) / left))
        : remaining;
    const item = await prepareFile(file, budget);
    added.push(item);
    remaining -= size(item);
    if (image) left -= file.size;
    else fixed -= file.size;
  }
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
