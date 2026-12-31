import host from "./dist/codex-host.js";
import { transcribe } from "./voice";

const handler = host.handlers["codex.ai.transcribe"];
if (typeof handler !== "function") throw Error("Incompatible voice host");
if (process.argv[2] === "--self-check") {
  console.log("inf-voice-v1");
} else if (process.argv[2] === "voice") {
  const reply = await transcribe(await Bun.stdin.json(), handler);
  await Bun.write(Bun.stdout, JSON.stringify(reply));
} else {
  process.exitCode = 1;
}
