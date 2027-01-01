import { timingSafeEqual } from "node:crypto";
import { validGatewayToken } from "../account.ts";
import { isOperation } from "../protocol.ts";
import { type Account, Changed, Denied, dots, type Transport } from "./dots.ts";

export function gateway(
  config: Account & { token: string },
  transport: Transport,
) {
  if (!validGatewayToken(config.token) || config.access === config.token)
    throw Error("Supply a separate gateway token.");
  const expected = Buffer.from(`Bearer ${config.token}`);
  const run = dots(config, transport);
  return async (req: Request) => {
    const denied = (status: number) => new Response(null, { status });
    if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/dots")
      return denied(404);
    const auth = Buffer.from(req.headers.get("authorization") ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return denied(401);
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
      return denied(415);
    const op: unknown = await req.json().catch(() => null);
    if (!isOperation(op)) return denied(400);
    try {
      const result = await run(
        op,
        AbortSignal.any([
          req.signal,
          AbortSignal.timeout(op.op === "wait" ? 78000 : 9000),
        ]),
      );
      const body = JSON.stringify(result);
      if (
        body.includes(config.access) ||
        body.includes(config.token) ||
        Buffer.byteLength(body) > 512 * 1024
      )
        return denied(502);
      return new Response(body, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return denied(
        e instanceof Denied ? 403 : e instanceof Changed ? 409 : 502,
      );
    }
  };
}

if (import.meta.main) {
  const env = (name: string) => {
    const value = Bun.env[name];
    if (!value) throw Error(`Missing ${name}`);
    return value;
  };
  const handler = gateway(
    {
      base: env("DOTS_API_BASE"),
      account: env("DOTS_ACCOUNT_ID"),
      user: env("DOTS_USER_ID"),
      access: env("DOTS_ACCESS_TOKEN"),
      token: env("DOTS_GATEWAY_TOKEN"),
    },
    (url, init) => fetch(url, init),
  );
  Bun.serve({
    hostname: "127.0.0.1",
    port: Number(Bun.env.DOTS_PORT ?? 8794),
    idleTimeout: 100,
    maxRequestBodySize: 65536,
    fetch: handler,
  });
}
