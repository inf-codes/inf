export const maxInputBytes = 35 * 1024 * 1024;

// Avoid Uint8Array.from(string, ...), which can allocate an array of tens
// of millions of JS values for a single large file in an older WebView.
export function attachmentBytes(data: string) {
  if ("fromBase64" in Uint8Array && typeof Uint8Array.fromBase64 === "function")
    return Uint8Array.fromBase64(data) as Uint8Array<ArrayBuffer>;
  const size =
    (data.length / 4) * 3 -
    (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  const bytes = new Uint8Array(size);
  const step = 1024 * 1024;
  for (let offset = 0; offset < data.length; offset += step) {
    const raw = atob(data.slice(offset, offset + step));
    const at = (offset / 4) * 3;
    for (let i = 0; i < raw.length; i++) bytes[at + i] = raw.charCodeAt(i);
  }
  return bytes;
}
