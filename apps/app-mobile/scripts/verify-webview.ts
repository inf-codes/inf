import { Buffer } from "node:buffer";

// Hermes keeps the page as a single string. Compare the packaged bytes
// against the current Vite output to catch stale or missing Metro input.
const html: string = require("../../app-frontend/dist-mobile/page.js");
const bundle = Buffer.from(await Bun.stdin.arrayBuffer());

if (
  !html ||
  (!bundle.includes(html) && !bundle.includes(Buffer.from(html, "utf16le")))
) {
  throw new Error(
    "The native bundle does not contain the current mobile WebView page",
  );
}
console.log("Verified the embedded mobile WebView page");
