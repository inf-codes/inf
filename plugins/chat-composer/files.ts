import {
  type FileType,
  fileName,
  type LocalFile,
  maxBytes,
  maxFiles,
} from "../chats/attachments";

export type FileError = "fileLimit" | "fileType" | "fileRead";

function bitmap(bytes: Uint8Array): FileType | undefined {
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

async function resize(file: File, budget: number) {
  if (!("createImageBitmap" in globalThis)) throw Error("fileType");
  const source = await createImageBitmap(file).catch(() => {
    throw Error("fileType");
  });
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw Error("fileRead");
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
      if (!result) throw Error("fileRead");
      if (result.size <= budget)
        return new Uint8Array(await result.arrayBuffer());
      scale *= Math.min(0.86, 0.93 * Math.sqrt(budget / result.size));
      if (scale < 0.1) break;
    }
    throw Error("fileLimit");
  } finally {
    source.close();
  }
}

export async function prepareFile(
  file: File,
  budget = maxBytes,
): Promise<LocalFile> {
  if (file.size > maxInputBytes || budget < 0) throw Error("fileLimit");
  const raw = new Uint8Array(await file.arrayBuffer());
  let name = fileName(file.name);
  let bytes: Uint8Array = raw;
  let mimeType = bitmap(raw);
  if (mimeType || /^image\/hei[cf]$/i.test(file.type)) {
    if (!mimeType || file.size > budget) {
      if (budget < 1024) throw Error("fileLimit");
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
      throw Error("fileType");
    if (file.size > budget) throw Error("fileLimit");
    if (bytes.includes(0)) throw Error("fileType");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw Error("fileType");
    }
    mimeType = "text/plain";
  }
  return {
    id: crypto.randomUUID(),
    name,
    mimeType,
    bytes,
    size: bytes.byteLength,
    resized: bytes !== raw,
  };
}

export async function prepareFiles(
  files: File[],
  existing: readonly LocalFile[],
) {
  if (existing.length + files.length > maxFiles) throw Error("fileLimit");
  let remaining =
    maxBytes - existing.reduce((size, file) => size + file.size, 0);
  const added: LocalFile[] = [];
  // Process sequentially to bound the number of decoded screenshots in memory.
  const fixedBytes = files.reduce(
    (total, file) =>
      file.type.startsWith("image/") ? total : total + file.size,
    0,
  );
  let fixed = fixedBytes;
  let left = files.reduce((sum, file) => sum + file.size, 0) - fixed;
  if (fixed > remaining && files.every((file) => !!file.type))
    throw Error("fileLimit");
  for (const file of files) {
    const image = file.type.startsWith("image/");
    const budget =
      image && left > remaining - fixed
        ? Math.max(0, Math.floor(((remaining - fixed) * file.size) / left))
        : remaining;
    const item = await prepareFile(file, budget);
    added.push(item);
    remaining -= item.size;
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
