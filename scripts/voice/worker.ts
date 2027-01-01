import { transcribe } from "./voice";

const action = process.argv[2];
if (action === "plugin") {
  try {
    const { serve } = await import("./companions");
    await serve();
  } catch {
    // Never log a request, a credential or a handler error.
    process.exitCode = 1;
  }
} else if (action === "--self-check" || action === "voice") {
  const { default: host } = await import("./dist/codex-host.js");
  const handler = host.handlers["codex.ai.transcribe"];
  if (typeof handler !== "function") throw Error("Incompatible voice host");
  if (action === "--self-check") {
    console.log("inf-voice-v1");
  } else {
    const reply = await transcribe(await Bun.stdin.json(), handler);
    await Bun.write(Bun.stdout, JSON.stringify(reply));
  }
} else {
  process.exitCode = 1;
}
