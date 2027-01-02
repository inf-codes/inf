// Only helpers statically linked into the application run here. The dispatch
// key and call context come from Core, never from a plugin's input.
import { writeSync } from "node:fs";
import type { CompanionFrame } from "../../packages/plugin-sdk/src/server";
import manifest from "../../plugins/dots/plugin.json";
import { companion } from "../../plugins/dots/service";

type Prompt = (data: object) => void;
type Handler = (frame: CompanionFrame, prompt: Prompt) => unknown;
const handlers = new Map<string, Handler>([
  [
    manifest.id,
    (frame, prompt) => companion(frame, undefined, undefined, prompt),
  ],
]);

export async function dispatch(frame: CompanionFrame, prompt: Prompt) {
  const handler = handlers.get(frame.plugin);
  if (!handler) throw Error("No packaged companion");
  return handler(frame, prompt);
}

export async function serve(handler: Handler = dispatch) {
  const raw = await Bun.stdin.text();
  if (Buffer.byteLength(raw) > 96 * 1024) throw Error();
  const frame: CompanionFrame = JSON.parse(raw);
  let prompted = false;
  const reply = await handler(frame, (prompt) => {
    if (!frame.interactive || prompted) throw Error();
    prompted = true;
    writeSync(1, `${JSON.stringify({ prompt })}\n`);
  });
  await Bun.write(Bun.stdout, `${JSON.stringify(reply)}\n`);
}
