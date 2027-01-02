// Verify deployment routing without an account, access token or access to user data.
import { strict as assert } from "node:assert";
import {
  authorize,
  origin,
  resource,
  revoke,
  scope,
  token,
} from "../../plugins/dots/mcp/protocol";
import { ticket } from "../../plugins/dots/protocol";

const local = "http://127.0.0.1:7768";
const base = Bun.argv[2] ?? local;
if (![origin, local, "http://127.0.0.1:7770"].includes(base))
  throw Error("Use the local broker, local proxy or pinned Inf origin");
const get = (path: string, init?: RequestInit) =>
  fetch(base + path, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(6000),
    ...init,
  });
const headers = { Origin: "tauri://localhost" };
const health = await get("/dots/healthz", { headers });
assert.equal(health.status, 200);
assert.equal(health.headers.get("access-control-allow-origin"), headers.Origin);
assert.deepEqual(await health.json(), { service: "inf-dots-mcp", version: 1 });

const path = "/.well-known/oauth-protected-resource/dots/mcp";
for (const suffix of [path, "/.well-known/oauth-protected-resource"]) {
  const metadata = await (await get(suffix)).json();
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.authorization_servers, [origin]);
  assert.deepEqual(metadata.scopes_supported, [scope]);
}
const auth = await (
  await get("/.well-known/oauth-authorization-server")
).json();
assert.equal(auth.issuer, origin);
assert.equal(auth.authorization_endpoint, authorize);
assert.equal(auth.token_endpoint, token);
assert.equal(auth.revocation_endpoint, revoke);
assert.equal(auth.client_id_metadata_document_supported, true);
assert.equal(auth.authorization_response_iss_parameter_supported, true);
assert.deepEqual(auth.code_challenge_methods_supported, ["S256"]);

const rpc = (method: string, params = {}, id: number | null = 1) =>
  get("/dots/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      ...(id !== null && { id }),
    }),
  });
const init = await rpc("initialize", { protocolVersion: "2025-11-25" });
assert.equal(init.status, 200);
assert.ok((await init.json()).result.capabilities.tools);
assert.equal((await rpc("notifications/initialized", {}, null)).status, 202);
const listed = await rpc("tools/list");
assert.equal(listed.status, 200);
const { tools } = (await listed.json()).result;
assert.deepEqual(
  tools.map((tool: { name: string }) => tool.name),
  ["search", "read", "run"],
);
for (const tool of tools) {
  assert.deepEqual(tool.securitySchemes, [{ type: "oauth2", scopes: [scope] }]);
  assert.deepEqual(tool._meta.securitySchemes, tool.securitySchemes);
  assert.equal(tool.inputSchema.type, "object");
}
assert.equal((await get("/dots/mcp")).status, 401);
const rejected = await rpc("tools/call", { name: "search", arguments: {} });
assert.equal(rejected.status, 401);
assert.equal((await rejected.json()).result.isError, true);
assert.ok(
  rejected.headers
    .get("www-authenticate")
    ?.includes(`resource_metadata="${origin}${path}"`),
);

await new Promise<void>((resolve, reject) => {
  const client: WebSocket = Reflect.construct(WebSocket, [
    `${base.replace(/^http/, "ws")}/dots/link`,
    { headers },
  ]);
  const timer = setTimeout(() => {
    client.close();
    reject(Error("No challenge received"));
  }, 6000);
  client.onclose = () => {
    clearTimeout(timer);
    reject(Error("WebSocket closed before challenge"));
  };
  client.onmessage = ({ data }) => {
    try {
      const challenge = JSON.parse(data);
      assert.equal(challenge.type, "challenge");
      assert.ok(ticket(challenge.nonce));
      resolve();
    } catch (error) {
      reject(error);
    } finally {
      clearTimeout(timer);
      client.close();
    }
  };
});
console.log(
  "Dots health, OAuth metadata, public search/read/run descriptors, rejection of anonymous calls and WebSocket upgrade passed",
);
