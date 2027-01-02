import { constants, open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CompanionFrame } from "@inf.codes/plugin-sdk/server";
import { type Account, parseAccount } from "./account.ts";
import { authorize, type Login, loginProvider, session } from "./auth.ts";
import { Changed, Denied, dots, type Transport } from "./gateway/dots.ts";
import { VoiceFailure } from "./gateway/voice.ts";
import { deviceProof } from "./mcp/device.ts";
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
  open?: Login["open"],
) {
  if (!isOperation(input)) return failure(400);
  try {
    const credentials = await config();
    const run = dots(credentials, transport, open);
    try {
      const body = await run(
        input,
        AbortSignal.timeout(
          input.op === "voice" || input.op === "connector" ? 18000 : 9000,
        ),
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
        error instanceof VoiceFailure
          ? error.status
          : error instanceof Denied
            ? 403
            : error instanceof Changed
              ? 409
              : 502,
      );
    }
  } catch {
    return failure(412);
  }
}

// Only direct plugin RPCs, never a provider turn or an agent task.
const allowed = {
  directory: "refresh",
  history: "history",
  send: "message",
  voice: "voice",
  connector: "connector",
};
export async function companion(
  { input, method, turnId, secret, interactive }: CompanionFrame,
  transport: Transport = (url, init) => fetch(url, init),
  login: () => Login = loginProvider,
  prompt?: (data: SignInPrompt) => void,
) {
  if (
    method === "connector" &&
    secret?.set === "dots" &&
    secret.key === "mcp" &&
    turnId === null &&
    interactive === false
  ) {
    try {
      const { $secret, ...body } = deviceProof(input, secret.value);
      return { status: 200, body, ...($secret && { $secret }) };
    } catch {
      return failure(400);
    }
  }
  if (
    turnId !== null ||
    secret?.set !== "dots" ||
    secret.key !== "account" ||
    typeof interactive !== "boolean"
  )
    return failure(400);
  if (interactive) {
    if (
      !prompt ||
      method !== "authorize" ||
      secret.value !== null ||
      !record(input) ||
      input.op !== "signIn" ||
      typeof input.device !== "boolean" ||
      Object.keys(input).length !== 2
    )
      return failure(400);
    try {
      const signed = await authorize(input.device, prompt, login());
      const verified = await execute(
        { op: "directory" },
        async () => signed.account,
        transport,
        [signed.refresh],
      );
      // Only a verified personal directory may replace a saved account.
      return verified.status === 200
        ? { ...verified, $secret: signed.replacement }
        : verified;
    } catch {
      return failure(401);
    }
  }
  if (!isOperation(input) || allowed[input.op] !== method) return failure(400);
  if (secret.value !== null) {
    try {
      const saved: unknown = JSON.parse(secret.value);
      if (record(saved) && saved.type === "oauth") {
        const signed = await session(saved, login);
        const result = await execute(
          input,
          async () => signed.account,
          transport,
          signed.privateValues,
          input.op === "connector" ? login().open : undefined,
        );
        // A refresh token may have rotated even if the room request failed.
        return signed.replacement
          ? { ...result, $secret: signed.replacement }
          : result;
      }
    } catch {
      return failure(412);
    }
  }
  if (input.op === "voice" || input.op === "connector") return failure(403);
  return execute(
    input,
    async () =>
      secret.value === null
        ? account(Bun.env.HOME ?? "")
        : parseAccount(secret.value),
    transport,
  );
}
