import type { useCore } from "@inf.codes/ui-runtime";
import { type Attachment, base64, chunkBytes, size } from "./files";

type Query = ReturnType<typeof useCore>["query"];

// A paired computer can still be running a Core or Conversation plugin
// predating staged files. Never retry these bytes as an oversized inline RPC.
function uploadFailure(error: unknown): never {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  if (code === "method_not_found")
    throw Error("Update Inf on the selected computer to upload large files.");
  if (code === "permission_denied")
    throw Error(
      "File upload blocked. Check the Inf version and plugin permissions on the selected computer.",
    );
  if (code === "upload_limit")
    throw Error(
      "Too many pending uploads on the selected computer. Try again later.",
    );
  throw error;
}

// Keep small drafts compatible with older hosts and avoid an extra round trip.
// Text can expand to six JSON characters per byte on its way to a provider.
export function needsUpload(files: Attachment[]) {
  return (
    files.some((file) => "blob" in file) ||
    files.reduce(
      (total, file) =>
        total + size(file) * (file.mime === "text/plain" ? 6 : 4 / 3),
      0,
    ) >
      3 * 1024 * 1024
  );
}

export async function uploadAttachments(
  query: Query,
  chatId: string,
  operationId: string,
  files: Attachment[],
  progress: (percent: number) => void,
  signal: AbortSignal,
) {
  const total = files.reduce((sum, file) => sum + size(file), 0);
  let transferred = 0;
  const refs = [];
  progress(0);
  for (const [index, file] of files.entries()) {
    const { name, mime } = file;
    const length = size(file);
    let uploadId: string | undefined;
    for (let start = 0; start < length; start += chunkBytes) {
      const end = Math.min(start + chunkBytes, length);
      const offset = (start / 3) * 4;
      const data =
        "data" in file
          ? file.data.slice(offset, offset + (chunkBytes / 3) * 4)
          : base64(
              new Uint8Array(await file.blob.slice(start, end).arrayBuffer()),
            );
      // Staging emits no events. Don't refresh the full conversation after
      // every chunk. Navigation aborts before any bytes can reach a new node.
      signal.throwIfAborted();
      const result = await query<{ uploadId: string }>("plugin.call", {
        plugin: "inf.conversation",
        method: "stageAttachment",
        params: {
          chatId,
          operationId,
          index,
          name,
          mime,
          size: length,
          offset,
          data,
        },
      }).catch(uploadFailure);
      signal.throwIfAborted();
      if (!result?.uploadId || (uploadId && uploadId !== result.uploadId))
        throw Error("The attachment upload was interrupted. Try again.");
      uploadId = result.uploadId;
      transferred += end - start;
      progress(Math.floor((100 * transferred) / total));
    }
    refs.push({ name, mime, uploadId });
  }
  return refs;
}
