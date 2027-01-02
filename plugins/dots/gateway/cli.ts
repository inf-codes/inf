// Optional standalone entry for operators. Inf uses the bundled companion.
import { account, execute } from "../service.ts";

export { account, execute };

if (import.meta.main) {
  let input: unknown;
  try {
    if (Bun.argv.length !== 3 || Bun.argv[2] !== "request") throw Error();
    const raw = await Bun.stdin.text();
    if (Buffer.byteLength(raw) > 65536) throw Error();
    input = JSON.parse(raw);
  } catch {
    input = null;
  }
  const result = await execute(
    typeof input === "object" &&
      input &&
      "op" in input &&
      (input.op === "voice" || input.op === "connector")
      ? null
      : input,
    () => account(Bun.env.HOME ?? ""),
    (url, init) => fetch(url, init),
  );
  console.log(JSON.stringify(result));
}
