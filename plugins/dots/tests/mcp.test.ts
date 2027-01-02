import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { connectChatGPT } from "../mcp/connector";
import { deviceProof } from "../mcp/device";
import { Link } from "../mcp/link";
import {
  authorize,
  callback,
  client,
  origin,
  resource,
  scope,
  token,
} from "../mcp/protocol";
import { startBroker } from "../mcp/server";

const verifier = randomBytes(48).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const fields = {
  redirect_uri: callback,
  client_id: client,
  resource,
  scope,
  response_type: "code",
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "synthetic_state",
};
const url = `${authorize}?${new URLSearchParams(fields)}`;
const config = {
  type: "OAUTH",
  authorization_url: authorize,
  authorization_server_base: origin,
  token_url: token,
  resource,
  client_id_metadata_document_supported: true,
  pkce_required: true,
  pkce_methods: ["S256"],
  scopes_supported: [scope],
};

test("Inf creates or reuses its own plugin, never starts OAuth outside the browser or sends pairing data to ChatGPT", async () => {
  const plugin = {
    scope: "USER",
    connector_id: "synthetic_inf",
    release: { display_name: "Inf", description: `Control Inf at ${resource}` },
  };
  for (const [plugins, changes, step] of [
    [[], {}, "approve"],
    [[plugin], {}, "approve"],
    [[plugin, plugin], {}, "manual"],
    [
      [{ ...plugin, release: { display_name: "Inf", description: "other" } }],
      {},
      "manual",
    ],
    [[], { resource: "https://bad.example" }, "manual"],
    [[], { authorization_url: "https://wrong.example" }, "manual"],
    [[], { pkce_methods: ["plain"] }, "manual"],
    [[], { token_url: "https://wrong.example" }, "manual"],
  ] as const) {
    const paths: string[] = [];
    const opened: string[] = [];
    const key = randomBytes(32).toString("base64url");
    const result = await connectChatGPT(
      async (path, body) => {
        paths.push(path);
        expect(JSON.stringify({ body, path })).not.toContain(key);
        if (path.startsWith("ps/plugins/")) return { plugins, pagination: {} };
        if (path.endsWith("oauth_config"))
          return { oauth_config: { ...config, ...changes } };
        if (path.endsWith("/mcp"))
          return { connector: { id: "synthetic_inf" } };
        throw Error("Unexpected request");
      },
      (value) => {
        opened.push(value);
        return true;
      },
      key,
    );
    expect(result).toEqual({ step });
    expect(opened).toEqual(
      step === "approve" ? [`${authorize}?browser=1#${key}`] : [],
    );
    expect(paths.some((path) => path.includes("/links/oauth"))).toBe(false);
    if (plugins.length) expect(paths).toHaveLength(1);
    else expect(paths).toHaveLength(step === "approve" ? 3 : 2);
  }
});

test("a signed-out client can discover the static tools, but cannot call any of them", async () => {
  const broker = startBroker(0);
  const local = `http://127.0.0.1:${broker.port}`;
  function rpc(method: string, params = {}, headers = {}) {
    return fetch(`${local}/dots/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method,
        params,
        ...(method !== "notifications/initialized" && { id: 0 }),
      }),
    });
  }
  try {
    expect((await rpc("initialize")).status).toBe(200);
    expect((await rpc("notifications/initialized")).status).toBe(202);
    const listed = await rpc("tools/list");
    expect(listed.status).toBe(200);
    const { result } = await listed.json();
    expect(Object.keys(result)).toEqual(["tools"]);
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "search",
      "read",
      "run",
    ]);
    for (const tool of result.tools) {
      expect(tool.securitySchemes).toEqual([
        { type: "oauth2", scopes: ["inf"] },
      ]);
      expect(tool._meta.securitySchemes).toEqual(tool.securitySchemes);
      const rejected = await rpc("tools/call", {
        name: tool.name,
        arguments: {},
      });
      expect(rejected.status).toBe(401);
      expect(await rejected.json()).toMatchObject({
        id: 0,
        result: {
          isError: true,
          _meta: {
            "mcp/www_authenticate": [rejected.headers.get("www-authenticate")],
          },
        },
      });
    }
    expect(
      (await rpc("tools/list", {}, { Authorization: "Bearer malformed" }))
        .status,
    ).toBe(401);
    expect(
      (await rpc("tools/list", {}, { Origin: "https://other.invalid" })).status,
    ).toBe(403);
    expect(
      (await fetch(`${local}/internal/stats`, { headers: { Origin: origin } }))
        .status,
    ).toBe(404);
    const counts = await (await fetch(`${local}/internal/stats`)).json();
    expect(counts).toMatchObject({
      publicLists: 1,
      authenticatedLists: 0,
      deniedCalls: 3,
      toolCalls: 0,
    });
    expect(Object.values(counts).every(Number.isSafeInteger)).toBe(true);
  } finally {
    await broker.stop();
  }
});

test("loopback broker performs an owner-approved PKCE exchange, routes MCP tools and revokes live and refresh tokens on disconnect", async () => {
  const server = startBroker(0);
  const local = `http://127.0.0.1:${server.port}`;
  // Bun's client supports custom upgrade headers in addition to the DOM API.
  const connect = (): WebSocket =>
    Reflect.construct(WebSocket, [
      `${local.replace("http:", "ws:")}/dots/link`,
      { headers: { Origin: "tauri://localhost" } },
    ]);
  const link = new Link(connect);
  const actions: string[] = [];
  let key = "";
  const dispose = link.bind(
    (signal) => async (command) => {
      signal.throwIfAborted();
      actions.push(command.action);
      return { items: [{ label: "Done" }] };
    },
    async (frame) => {
      if (frame.action === "enroll") {
        const { key, signature } = deviceProof(
          { ...frame, resume: false, binding: "test" },
          null,
        );
        return { key, signature, revision: 1 };
      }
      if (frame.action === "connect") {
        key = frame.pairing;
        return { step: "manual" };
      }
      return { ok: true };
    },
  );
  const post = async (path: string, data: Record<string, string>) =>
    fetch(local + path, {
      method: "POST",
      body: new URLSearchParams(data),
      redirect: "manual",
      headers: { Origin: origin },
    });
  const wait = async (step: ReturnType<Link["read"]>["step"]) => {
    for (let i = 0; i < 80 && link.read().step !== step; i++)
      await Bun.sleep(15);
    expect(link.read().step).toBe(step);
  };
  try {
    link.connect();
    await wait("manual");
    const metadata = await fetch(
      `${local}/.well-known/oauth-protected-resource/dots/mcp`,
    );
    expect(await metadata.json()).toMatchObject({ resource });
    expect((await fetch(`${local}/dots/mcp`)).status).toBe(401);
    expect(
      (
        await fetch(
          local +
            "/dots/oauth/authorize?" +
            new URLSearchParams({
              ...fields,
              redirect_uri: "https://example.org/",
            }),
        )
      ).status,
    ).toBe(400);
    const page = await fetch(local + url.slice(origin.length));
    const html = await page.text();
    expect(html).not.toContain(key);
    const id = html.match(/name="id" value="([\w-]+)"/)?.[1];
    if (!id) throw Error("No consent form");
    const consent = await post("/dots/oauth/approve", { id, pair: key });
    expect(consent.status).toBe(303);
    expect((await post("/dots/oauth/approve", { id, pair: key })).status).toBe(
      400,
    );
    const location = new URL(consent.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(callback);
    expect(location.searchParams.get("iss")).toBe(origin);
    expect(location.searchParams.get("state")).toBe(fields.state);
    const grant = {
      client_id: client,
      resource,
      grant_type: "authorization_code",
      redirect_uri: callback,
      code: location.searchParams.get("code") ?? "",
      code_verifier: verifier,
    };
    const issue = (input: Record<string, string>) =>
      post("/dots/oauth/token", input);
    expect(
      (await issue({ ...grant, code_verifier: "B".repeat(48) })).status,
    ).toBe(400);
    expect(
      (await issue({ ...grant, resource: "https://wrong.example/" })).status,
    ).toBe(400);
    const access = (await (await issue(grant)).json()) as {
      access_token: string;
      refresh_token: string;
    };
    await wait("linked");
    expect((await issue(grant)).status).toBe(400);
    const rpc = async (
      method: string,
      params: object = {},
      bearer = access.access_token,
    ) =>
      fetch(`${local}/dots/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method, id: 7, params }),
      });
    const rejected = await rpc(
      "tools/call",
      {
        name: "run",
        arguments: {
          action: "create",
          title: "Blocked",
          operationId: "unlinked-1",
        },
      },
      "invalid",
    );
    expect(rejected.status).toBe(401);
    const hint = rejected.headers.get("WWW-Authenticate");
    expect(hint).toContain(
      'resource_metadata="' +
        origin +
        '/.well-known/oauth-protected-resource/dots/mcp"',
    );
    expect(hint).toContain('error="invalid_token"');
    expect(hint).toContain("error_description=");
    expect(await rejected.json()).toMatchObject({
      id: 7,
      result: { isError: true, _meta: { "mcp/www_authenticate": [hint] } },
    });
    expect(actions).toEqual([]);
    expect(
      await (await rpc("initialize", { protocolVersion: "2025-11-25" })).json(),
    ).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
    expect(await (await rpc("tools/list")).json()).toMatchObject({
      result: {
        tools: [{ name: "search" }, { name: "read" }, { name: "run" }],
      },
    });
    for (const input of [
      { name: "read", arguments: { action: "create", title: "Test" } },
      {
        name: "run",
        arguments: {
          action: "create",
          title: "Test",
          operationId: "request-test",
          permission: "full",
        },
      },
    ]) {
      expect(await (await rpc("tools/call", input)).json()).toMatchObject({
        result: { isError: true },
      });
    }
    expect(actions).toEqual([]);
    const write = {
      name: "run",
      arguments: {
        action: "create",
        title: "Test",
        operationId: "request-test",
      },
    };
    const answer = await rpc("tools/call", write);
    expect(await answer.json()).toMatchObject({
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ items: [{ label: "Done" }] }),
          },
        ],
      },
    });
    expect(await (await rpc("tools/call", write)).json()).toMatchObject({
      result: { isError: true },
    });
    expect(actions).toEqual(["create"]);
    const rotate = {
      grant_type: "refresh_token",
      client_id: client,
      resource,
      refresh_token: access.refresh_token,
    };
    const next = (await (await issue(rotate)).json()) as typeof access;
    expect((await rpc("ping")).status).toBe(401);
    expect((await rpc("ping", {}, next.access_token)).status).toBe(200);
    await link.disconnect();
    for (
      let i = 0;
      i < 100 && (await rpc("ping", {}, next.access_token)).status === 200;
      i++
    )
      await Bun.sleep(10);
    expect((await rpc("ping", {}, next.access_token)).status).toBe(401);
    expect(
      (await issue({ ...rotate, refresh_token: next.refresh_token })).status,
    ).toBe(400);
  } finally {
    dispose();
    await server.stop();
  }
}, 12000);
