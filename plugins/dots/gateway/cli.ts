// Standalone owner-installed companion. No HTTP listener or runtime discovery.
import { constants, open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isOperation, record } from "../protocol.ts";
import { type Account, Changed, Denied, dots, type Transport } from "./dots.ts";

export async function account(home: string): Promise<Account> {
  const path = join(home, ".config/inf/dots.json");
  if (!isAbsolute(home) || !process.getuid || (await realpath(path)) !== path)
    throw Error();
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.size > 16384
    )
      throw Error();
    const json: unknown = JSON.parse(await file.readFile("utf8"));
    if (
      !record(json) ||
      Object.keys(json).length !== 4 ||
      typeof json.base !== "string" ||
      typeof json.account !== "string" ||
      typeof json.user !== "string" ||
      typeof json.access !== "string" ||
      !/^[A-Za-z0-9._~+/=:-]{16,8192}$/.test(json.access)
    )
      throw Error();
    return {
      base: json.base,
      account: json.account,
      user: json.user,
      access: json.access,
    };
  } finally {
    await file.close();
  }
}

export async function execute(
  input: unknown,
  config: () => Promise<Account>,
  transport: Transport,
) {
  const failure = (status: number) => ({ status, body: null });
  if (!isOperation(input)) return failure(400);
  try {
    const credentials = await config();
    const run = dots(credentials, transport);
    try {
      const body = await run(
        input,
        AbortSignal.timeout(input.op === "wait" ? 78000 : 9000),
      );
      const text = JSON.stringify(body);
      if (
        text.includes(credentials.access) ||
        Buffer.byteLength(text) > 512 * 1024
      )
        return failure(502);
      return { status: 200, body };
    } catch (error) {
      return failure(
        error instanceof Denied ? 403 : error instanceof Changed ? 409 : 502,
      );
    }
  } catch {
    return failure(412);
  }
}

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
    input,
    () => account(Bun.env.HOME ?? ""),
    (url, init) => fetch(url, init),
  );
  console.log(JSON.stringify(result));
}
