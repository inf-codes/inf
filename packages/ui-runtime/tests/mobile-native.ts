import { CString, dlopen, suffix } from "bun:ffi";
import { join } from "node:path";
import { target } from "../../../apps/core/tests/harness";

// A process worker replaces the native Expo module's background queue.
// In particular, pair.finish blocks until another device approves.
const profile = Bun.argv[2];
if (!profile) throw Error("Missing test profile");
const library = join(
  target,
  "debug",
  `${process.platform === "win32" ? "" : "lib"}inf_transport.${suffix}`,
);
const { symbols } = dlopen(library, {
  inf_transport_call: { args: ["ptr"], returns: "ptr" },
  inf_transport_free: { args: ["ptr"], returns: "void" },
});
for await (const line of console) {
  if (!line.trim()) continue;
  const request = JSON.parse(line);
  request.params.profile = profile;
  const bytes = Buffer.from(`${JSON.stringify(request)}\0`);
  const result = symbols.inf_transport_call(bytes);
  if (!result) throw Error("Native bridge returned no response");
  try {
    await Bun.write(Bun.stdout, `${new CString(result)}\n`);
  } finally {
    symbols.inf_transport_free(result);
  }
}
