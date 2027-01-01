import { constants, open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CompanionFrame } from "@inf.codes/plugin-sdk/server";
import { type Account, parseAccount } from "./account.ts";
import { authorize, type Login, loginProvider, session } from "./auth.ts";
import { Changed, Denied, dots, type Transport } from "./gateway/dots.ts";
import { isOperation, record, type SignInPrompt } from "./protocol.ts";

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
    return parseAccount(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

const failure = (status: number) => ({ status, body: null });

export async function execute(
  input: unknown,
  config: () => Promise<Account>,
  transport: Transport,
  privateValues: string[] = [],
) {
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
        privateValues.some((value) => text.includes(value)) ||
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

// Only a directly requested directory or history read may run outside a turn.
// Core supplies both the calling method and the live turn ID.
export async function companion(
  { input, method, turnId, secret, interactive }: CompanionFrame,
  transport: Transport = (url, init) => fetch(url, init),
  login: () => Login = loginProvider,
  prompt?: (data: SignInPrompt) => void,
) {
  if (secret?.set !== "dots" || secret.key !== "account" || typeof interactive !== "boolean")
    return failure(400);
  if (interactive) {
    if (!prompt || method !== "authorize" || turnId !== null || secret.value !== null ||
        !record(input) || input.op !== "signIn" || typeof input.device !== "boolean" ||
        Object.keys(input).length !== 2) return failure(400);
    try {
      const signed = await authorize(input.device, prompt, login());
      const verified = await execute({ op: "directory" }, async () => signed.account, transport, [signed.refresh]);
      // Only a verified personal directory may replace a saved account.
      return verified.status === 200 ? { ...verified, $secret: signed.replacement } : verified;
    } catch {
      return failure(401);
    }
  }
  if (
    !isOperation(input) ||
    (input.op === "directory"
      ? method !== "refresh" || turnId !== null
      : input.op === "history"
        ? method !== "history" || turnId !== null
        : method !== "provider.run" || turnId !== input.request)
  )
    return failure(400);
  if (secret.value !== null) {
    try {
      const saved: unknown = JSON.parse(secret.value);
      if (record(saved) && saved.type === "oauth") {
        const signed = await session(saved, login);
        const result = await execute(input, async () => signed.account, transport, signed.privateValues);
        // A refresh token may have rotated even if the room request failed.
        return signed.replacement ? { ...result, $secret: signed.replacement } : result;
      }
    } catch {
      return failure(412);
    }
  }
  return execute(
    input,
    async () =>
      secret.value === null
        ? account(Bun.env.HOME ?? "")
        : parseAccount(secret.value),
    transport,
  );
}
