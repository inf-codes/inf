import { expect } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Page, Route } from "playwright-core";
import {
  authorize,
  callback,
  client,
  health,
  origin,
  resource,
  scope,
  socket,
  token,
} from "../../../plugins/dots/mcp/protocol";
import { startBroker } from "../../../plugins/dots/mcp/server";

export async function unavailableMCP(page: Page) {
  await page.route(health, (route) =>
    route.fulfill({
      json: { service: "unavailable" },
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  await page.routeWebSocket(socket, (route) => route.close());
}

// ChatGPT and the OS browser opener are simulated. By default all services
// are on loopback. A deployment check can opt in to the pinned Inf broker
// with an isolated synthetic device. Never follow the ChatGPT redirect.
export async function testMCP(page: Page, home: string) {
  const broker =
    Bun.env.INF_DOTS_MCP_PUBLIC_TEST === "1"
      ? undefined
      : startBroker(0, join(home, "mcp-test.sqlite"));
  const base = broker ? `http://127.0.0.1:${broker.port}` : origin;
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    code_challenge_method: "S256",
    state,
    client_id: client,
    resource,
    scope,
    redirect_uri: callback,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const requestUrl = `${authorize}?${params}`;
  await Bun.write(
    join(home, "mcp-fixture.json"),
    JSON.stringify({
      "ps/plugins/list?scope=USER&limit=200": { plugins: [], pagination: {} },
      "aip/connectors/mcp/oauth_config": {
        oauth_config: {
          type: "OAUTH",
          resource,
          authorization_url: authorize,
          authorization_server_base: origin,
          token_url: token,
          pkce_required: true,
          pkce_methods: ["S256"],
          client_id_metadata_document_supported: true,
          scopes_supported: [scope],
        },
      },
      "aip/connectors/mcp": { connector: { id: "local-fixture" } },
    }),
  );
  const headers = { Origin: "tauri://localhost" };
  await page.route(health, async (route) => {
    const response = await fetch(`${base}/dots/healthz`, { headers });
    expect(response.headers.get("access-control-allow-origin")).toBe(
      headers.Origin,
    );
    // The test workbench runs under file://, unlike production desktop.
    await route.fulfill({
      json: await response.json(),
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  let active: WebSocket | undefined;
  await page.routeWebSocket(socket, (route) => {
    const server: WebSocket = Reflect.construct(WebSocket, [
      `${base.replace(/^http/, "ws")}/dots/link`,
      { headers },
    ]);
    active = server;
    server.onmessage = ({ data }) => route.send(data);
    server.onclose = () => void route.close().catch(() => {});
    route.onMessage((data) => {
      if (typeof data === "string") server.send(data);
      else server.close();
    });
    route.onClose(() => server.close());
  });
  let access = "";
  async function approve() {
    const launch = Bun.file(join(home, "mcp-open"));
    await expect.poll(() => launch.exists()).toBe(true);
    const url = new URL(await launch.text());
    expect(url.origin + url.pathname + url.search).toBe(
      `${authorize}?browser=1`,
    );
    expect(url.hash.length).toBe(44);
    const approval = await page.context().newPage();
    // Also cover clicking Connect on ChatGPT before opening Inf. Keep
    // this extra pending authorization and its fallback code local.
    const pending = broker ? await page.context().newPage() : undefined;
    let code = "";
    try {
      const intercept = async (route: Route) => {
        const req = route.request();
        const target = new URL(req.url());
        if (target.href === "https://chatgpt.com/plugins") {
          // Simulate ChatGPT's Connect button and the cross-site top-level
          // return. No real account, browser login, OAuth code or user key.
          expect(req.headers().referer).toBeUndefined();
          return route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: `<a href="${requestUrl.replaceAll("&", "&amp;")}">Link Inf</a>`,
          });
        }
        if (target.origin !== origin) return route.abort();
        // WebKit can intercept before it appends the Cookie header. Only
        // forward the test context's scoped, HttpOnly Inf cookie to this broker.
        const cookie: Record<string, string> = {};
        const bound = (await approval.context().cookies(origin)).find(
          (c) => c.name === "__Host-inf-dots",
        );
        if (bound) cookie.Cookie = `${bound.name}=${bound.value}`;
        if (
          req.method() === "GET" &&
          target.pathname === "/dots/oauth/authorize"
        ) {
          // For public verification, let the actual browser perform the
          // cross-site GET with its own SameSite cookie policy.
          if (!broker)
            return route.continue({
              headers: { ...req.headers(), "accept-language": "ru" },
            });
          const response = await fetch(base + target.pathname + target.search, {
            headers: { "Accept-Language": "ru", ...cookie },
            redirect: "manual",
          });
          return route.fulfill({
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: await response.text(),
          });
        }
        if (
          req.method() !== "POST" ||
          target.pathname !== "/dots/oauth/approve"
        )
          return route.abort();
        expect(req.headers().origin).toBe(origin);
        const fields = new URLSearchParams(req.postData() ?? "");
        const preparing = fields.get("browser") === "1";
        if (preparing) {
          expect(fields.get("pair")?.length).toBe(43);
          if (!broker) return route.continue();
        } else expect(fields.has("pair")).toBe(false);
        const consent = await fetch(base + target.pathname, {
          method: "POST",
          redirect: "manual",
          headers: {
            ...cookie,
            Origin: req.headers().origin,
            "Content-Type": req.headers()["content-type"],
          },
          body: req.postData(),
        });
        if (preparing || fields.get("check") === "1") {
          if (preparing) expect(consent.status).toBe(204);
          else expect([400, 204]).toContain(consent.status);
          return route.fulfill({
            status: consent.status,
            headers: Object.fromEntries(consent.headers),
          });
        }
        expect(consent.status).toBe(303);
        const redirect = new URL(consent.headers.get("location") ?? "");
        expect(redirect.origin + redirect.pathname).toBe(callback);
        expect(redirect.searchParams.get("iss")).toBe(origin);
        expect(redirect.searchParams.get("state")).toBe(state);
        code = redirect.searchParams.get("code") ?? "";
        // Never follow the redirect to ChatGPT.
        return route.fulfill({
          status: 200,
          body: "Approved locally",
          headers: { "set-cookie": consent.headers.get("set-cookie") ?? "" },
        });
      };
      await approval.route("**/*", intercept);
      if (pending) {
        await pending.route("**/*", intercept);
        const first = new URL(requestUrl);
        first.searchParams.set("state", "existing-tab");
        await pending.goto(first.href);
        const confirm = pending.locator("#confirm");
        expect(await confirm.isDisabled()).toBe(true);
        await pending.locator("summary").click();
        const field = pending.locator("input[name=pair]");
        await field.fill("test");
        expect(await confirm.isDisabled()).toBe(true);
        await field.fill("Z".repeat(43));
        expect(await confirm.isEnabled()).toBe(true);
        await field.clear();
      }
      // Test the same desktop handoff and ChatGPT-initiated callback as
      // production. Remove the fragment immediately on the relay page.
      await approval.goto(url.href, { waitUntil: "commit" });
      await approval.getByRole("link", { name: "Link Inf" }).waitFor();
      expect(approval.url()).toBe("https://chatgpt.com/plugins");
      const cookies = await page.context().cookies(origin);
      const handle = cookies.find((c) => c.name === "__Host-inf-dots");
      expect(
        !!handle &&
          handle.secure &&
          handle.httpOnly &&
          handle.sameSite === "Lax",
      ).toBe(true);
      if (pending) {
        await pending.bringToFront();
        await pending.evaluate(() => window.dispatchEvent(new Event("focus")));
        await pending
          .locator("#pairing")
          .waitFor({ state: "detached", timeout: 3500 });
        expect(await pending.locator("#confirm").isEnabled()).toBe(true);
        expect(code.length).toBe(0);
        await approval.bringToFront();
      }
      await approval.getByRole("link", { name: "Link Inf" }).click();
      await approval.waitForURL(authorize);
      expect(await approval.locator("input[name=pair]").count()).toBe(0);
      expect(await approval.locator("input[name=pair]").isVisible()).toBe(
        false,
      );
      if (Bun.env.INF_DOTS_CAPTURE)
        await approval.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, "native-consent.png"),
        });
      await approval
        .getByRole("button", { name: "Подключить", exact: true })
        .click();
      await expect.poll(() => code.length).toBe(43);
    } finally {
      await pending?.close();
      await approval.close();
    }
    const exchange = await fetch(`${base}/dots/oauth/token`, {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: client,
      }),
    });
    expect(exchange.status).toBe(200);
    access = (await exchange.json()).access_token;
    expect(access.length).toBe(43);
  }
  let id = 0;
  async function request(method: string, params: object = {}) {
    return fetch(`${base}/dots/mcp`, {
      method: "POST",
      redirect: "error",
      headers: {
        ...(access && { Authorization: `Bearer ${access}` }),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id: ++id }),
    });
  }
  async function rpc(method: string, params?: object) {
    const reply = await request(method, params);
    expect(reply.status).toBe(200);
    const body = await reply.json();
    expect(body.error).toBeUndefined();
    return body.result;
  }
  return {
    approve,
    rpc,
    offline: () => active?.close(),
    status: async () => (await request("ping")).status,
    endpoint: broker ? "loopback" : resource,
    stop: async () => {
      if (broker) return broker.stop();
      if (access) {
        const response = await fetch(`${base}/dots/oauth/revoke`, {
          method: "POST",
          redirect: "error",
          body: new URLSearchParams({ client_id: client, token: access }),
        });
        expect(response.status).toBe(200);
      }
    },
  };
}
