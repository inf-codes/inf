import { expect } from "bun:test";
import type { start } from "./harness";

export const partSize = 3 * 256 * 1024;

// A pair larger than an RPC frame. Split a multibyte character between
// parts and include metacharacters that need escaping on a JSON stream.
export async function stagePair(
  core: ReturnType<typeof start>,
  chatId: string,
  operationId: string,
  length = 3 * partSize + 1,
) {
  const text = Buffer.alloc(length, 65);
  text.write('🚲\n"\\\t', partSize - 1);
  const png = Buffer.alloc(length, 129);
  png.write("89504e470d0a1a0a", 0, "hex");
  const attachments = [];
  for (const [index, bytes] of [text, png].entries()) {
    const meta =
      index === 0
        ? { name: 'документ "1".txt', mime: "text/plain" }
        : { name: "picture.png", mime: "image/png" };
    let uploadId: string | undefined;
    for (let start = 0; start < length; start += partSize) {
      const result = await core.conversation("stageAttachment", {
        chatId,
        operationId,
        index,
        ...meta,
        size: length,
        offset: (start / 3) * 4,
        data: bytes.subarray(start, start + partSize).toString("base64"),
      });
      expect(result.uploadId).toBe(uploadId ?? result.uploadId);
      uploadId = result.uploadId;
    }
    attachments.push({ ...meta, uploadId });
  }
  return { attachments, text, png };
}
