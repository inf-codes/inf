import { Buffer } from "node:buffer";
import { join } from "node:path";

// Hermes keeps the page as a single string. Compare the packaged bytes
// against the current workbench to catch stale or missing Metro input.
const { html } = await Bun.file(
  join(import.meta.dir, "../dist/workbench.json"),
).json();
const bundle = Buffer.from(await Bun.stdin.arrayBuffer());

if (
  typeof html !== "string" ||
  !html ||
  (!bundle.includes(html) && !bundle.includes(Buffer.from(html, "utf16le")))
) {
  throw new Error(
    "The native bundle does not contain the current mobile WebView page",
  );
}
console.log("Verified the embedded mobile WebView page");
