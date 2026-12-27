import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { chunkBytes } from "../chats/attachments";

export const maxDocument = 5 * 1024 * 1024;
export const maxAssets = 16 * 1024 * 1024;
export type Target = {
  source: "workspace" | "thread-storage";
  file: string;
  height?: number;
};

export function validPath(path: string) {
  return (
    !!path &&
    path.length <= 4096 &&
    path.trim() === path &&
    !path.startsWith("~") &&
    !/[\\:\p{Cc}]/u.test(path) &&
    path
      .split("/")
      .every(
        (part) => part && !/[. ]$/.test(part) && part.toLowerCase() !== ".git",
      )
  );
}

export function parseDirective(body: string): Target | undefined {
  const values = new Map<string, string>();
  let rest = body.trim();
  while (rest) {
    const match =
      /^(file|source|height)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\d+))(?=\s|$)/.exec(
        rest,
      );
    if (!match || values.has(match[1])) return;
    values.set(match[1], match[2] ?? match[3] ?? match[4]);
    rest = rest.slice(match[0].length).trimStart();
  }
  const file = values.get("file")?.replace(/^(?:\.\/)+/, "");
  const source = values.get("source") ?? "workspace";
  const height = values.get("height");
  if (
    !file ||
    !validPath(file) ||
    !/\.(?:html?|md|markdown)$/i.test(file) ||
    (source !== "workspace" && source !== "thread-storage") ||
    (height !== undefined &&
      (!/^\d+$/.test(height) || +height < 80 || +height > 2000))
  )
    return;
  return { file, source, ...(height && { height: Number(height) }) };
}

export type Reader = (
  asset?: string,
  budget?: number,
) => Promise<{ bytes: Uint8Array; sha256: string }>;

// File data is never part of a replicated snapshot. The hash identifies the
// same version across chunks, including when a file changes without resizing.
export function previewReader(
  dispatch: Dispatch,
  nodeId: string,
  id: string,
  { source, file }: Target,
  signal: AbortSignal,
): Reader {
  return async (asset, budget = maxDocument) => {
    let bytes: Uint8Array | undefined;
    let sha256 = "";
    let offset = 0;
    do {
      signal.throwIfAborted();
      const part = await dispatch(nodeId, {
        plugin: "inline-vis",
        action: "preview",
        payload: { id, source, file, offset, ...(asset && { asset }) },
      });
      signal.throwIfAborted();
      if (
        !isObject(part) ||
        typeof part.size !== "number" ||
        !Number.isSafeInteger(part.size) ||
        part.size < 0 ||
        part.size > Math.min(maxDocument, budget) ||
        typeof part.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(part.sha256) ||
        typeof part.data !== "string" ||
        part.data.length > (chunkBytes / 3) * 4
      )
        throw Error("Invalid preview");
      if (!bytes) {
        bytes = new Uint8Array(part.size);
        sha256 = part.sha256;
      }
      const chunk = atob(part.data);
      if (
        part.size !== bytes.length ||
        sha256 !== part.sha256 ||
        chunk.length !== Math.min(chunkBytes, bytes.length - offset)
      )
        throw Error("Inconsistent preview");
      for (let i = 0; i < chunk.length; i++)
        bytes[offset + i] = chunk.charCodeAt(i);
      offset += chunk.length;
    } while (offset < bytes.length);
    return { bytes, sha256 };
  };
}

export function decode(bytes: Uint8Array) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw Error("Binary document");
  return text;
}
