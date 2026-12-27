import type { Json } from "./state";

export type { Json } from "./state";

interface Connection {
  port: number;
  token: string;
}

export class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** For trusted local tools. Never pass the RPC token to a plugin or webview. */
export function createClient({ port, token }: Connection) {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[0-9a-f]{64}$/.test(token)
  ) {
    throw new Error("Invalid local RPC configuration");
  }
  let nextId = 0;

  async function request(input: Json): Promise<Json> {
    const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(35_000),
    });
    if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
    return response.status === 204 ? null : ((await response.json()) as Json);
  }

  return {
    request,
    async call(
      plugin: string,
      method: string,
      payload: Json = null,
      target?: string,
    ) {
      const id = ++nextId;
      const params: Record<string, Json> = { payload };
      if (target !== undefined) params.target = target;
      const reply = (await request({
        jsonrpc: "2.0",
        id,
        method: `${plugin}.${method}`,
        params,
      })) as {
        id: number;
        error?: { code: number; message: string };
        result: Json;
      };
      if (reply?.id !== id) throw new Error("Unexpected RPC response");
      if (reply.error)
        throw new RpcError(reply.error.code, reply.error.message);
      return reply.result;
    },
  };
}
