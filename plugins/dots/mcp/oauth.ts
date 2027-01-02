import { randomBytes } from "node:crypto";
import { ticket } from "../protocol";
import { consent, expired, prepareBrowser } from "./pages";
import {
  authorization,
  authorize,
  callback,
  client,
  origin,
  resource,
  revoke,
  scope,
  token,
} from "./protocol";

import { digest, type Store } from "./store";

const random = () => randomBytes(32).toString("base64url");

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
export const json = (data: unknown, status = 200) =>
  Response.json(data, { headers, status });
const failure = (error = "invalid_grant") => json({ error }, 400);
// Supply both HTTP discovery and ChatGPT's tool-level reauthorization hint.
// No connection, task or token identifiers are reflected in the challenge.
const challenge = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/dots/mcp", scope="${scope}"`;
export function unauthorized(toolId?: string | number) {
  const hint = `${challenge}, error="invalid_token", error_description="Connect ChatGPT in Inf settings"`;
  const options = {
    status: 401,
    headers: {
      ...headers,
      "WWW-Authenticate": toolId === undefined ? challenge : hint,
    },
  };
  if (toolId === undefined) return new Response(null, options);
  return Response.json(
    {
      jsonrpc: "2.0",
      id: toolId,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: "Connect ChatGPT in Inf under Settings → Dots → Manage Inf.",
          },
        ],
        _meta: { "mcp/www_authenticate": [hint] },
      },
    },
    options,
  );
}
const server = {
  issuer: origin,
  authorization_endpoint: authorize,
  token_endpoint: token,
  revocation_endpoint: revoke,
  revocation_endpoint_auth_methods_supported: ["none"],
  authorization_response_iss_parameter_supported: true,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [scope],
  client_id_metadata_document_supported: true,
};
const metadata = {
  resource,
  authorization_servers: [origin],
  scopes_supported: [scope],
  bearer_methods_supported: ["header"],
};

const cookieName = "__Host-inf-dots";
const cookie = (value: string, seconds: number) =>
  `${cookieName}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
function browserID(request: Request) {
  const values = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .filter((item) => item.startsWith(`${cookieName}=`));
  const value =
    values?.length === 1 ? values[0]?.slice(cookieName.length + 1) : undefined;
  return ticket(value) ? digest(value) : undefined;
}

async function form(req: Request) {
  if (
    req.method !== "POST" ||
    req.headers.get("content-type")?.split(";")[0] !==
      "application/x-www-form-urlencoded"
  )
    return;
  const raw = await req.text();
  if (raw.length > 8192) return;
  const fields = new URLSearchParams(raw);
  if (new Set(fields.keys()).size !== fields.size) return;
  return fields;
}
type Pair = { device: string; expires: number };
type RequestGrant = {
  state: string;
  challenge: string;
  expires: number;
  browser?: string;
};

function redirect(start: RequestGrant, param: "code" | "error", value: string) {
  const target = new URL(callback);
  target.searchParams.set(param, value);
  target.searchParams.set("state", start.state);
  target.searchParams.set("iss", origin);
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: target.href,
      ...(start.browser && { "Set-Cookie": cookie("", 0) }),
    },
  });
}

// Pending codes are single-use and bound to the proven device. Only hashes
// for established grants survive a restart, never ChatGPT credentials.
export function oauth(
  db: Store,
  linked: (device: string) => void,
  revoked: (device: string) => void,
  now = Date.now,
) {
  const stats = {
    browserPrepares: 0,
    starts: 0,
    invalidStarts: 0,
    browserStarts: 0,
    approvals: 0,
    cancelled: 0,
    tokenRequests: 0,
    issued: 0,
    invalidClient: 0,
    invalidResource: 0,
    invalidRedirect: 0,
    invalidScope: 0,
    invalidCode: 0,
    invalidVerifier: 0,
  };
  const starts = new Map<string, RequestGrant>();
  const pairs = new Map<string, Pair & { browser?: string }>();
  const browsers = new Map<string, Pair & { pair: string }>();
  function browserPair(request: Request) {
    const id = browserID(request);
    const binding = id && browsers.get(id);
    return binding &&
      binding.expires > now() &&
      pairs.get(binding.pair)?.browser === id
      ? id
      : undefined;
  }
  const codes = new Map<string, Pair & { challenge: string }>();
  function cancel(device: string) {
    for (const entries of [pairs, codes, browsers])
      for (const [id, value] of entries)
        if (value.device === device) entries.delete(id);
  }
  function sweep() {
    for (const entries of [starts, pairs, codes, browsers])
      for (const [id, value] of entries)
        if (value.expires <= now()) entries.delete(id);
    db.sweep();
  }
  function issue(device: string) {
    const access_token = random(),
      refresh_token = random();
    db.save(device, access_token, refresh_token);
    return json({
      token_type: "Bearer",
      access_token,
      refresh_token,
      expires_in: 3600,
      scope,
    });
  }
  async function handle(request: Request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const ru = /^ru\b/i.test(request.headers.get("Accept-Language") ?? "");
    const invalidPair = () =>
      request.headers.get("accept")?.includes("text/html")
        ? expired(ru)
        : failure();
    if (request.method === "GET") {
      if (path === "/.well-known/oauth-authorization-server")
        return json(server);
      if (
        path === "/.well-known/oauth-protected-resource/dots/mcp" ||
        path === "/.well-known/oauth-protected-resource"
      )
        return json(metadata);
      if (path === "/dots/oauth/authorize") {
        if (url.search === "?browser=1") return prepareBrowser(ru);
        const start = authorization(new URL(path + url.search, origin));
        if (!start) {
          stats.invalidStarts++;
          return failure("invalid_request");
        }
        if (starts.size >= 4096) return json({ error: "busy" }, 429);
        const id = random();
        const browser = browserPair(request);
        starts.set(id, { ...start, browser, expires: now() + 300000 });
        stats.starts++;
        if (browser) stats.browserStarts++;
        return consent(id, ru, !!browser);
      }
    }
    if (path === "/dots/oauth/approve") {
      if (request.headers.get("origin") !== origin) return failure();
      const f = await form(request);
      if (!f) return failure("invalid_request");
      // Only bind this browser to a live, proven device. ChatGPT starts
      // OAuth itself. This POST cannot grant access or issue an OAuth code.
      if (f.get("browser") === "1") {
        const input = f.get("pair");
        if (f.size !== 2 || !ticket(input)) return failure("invalid_request");
        const pair = digest(input);
        const grant = pairs.get(pair);
        if (!grant || grant.browser || grant.expires <= now())
          return invalidPair();
        const handle = random();
        grant.browser = digest(handle);
        browsers.set(grant.browser, {
          pair,
          device: grant.device,
          expires: grant.expires,
        });
        stats.browserPrepares++;
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            "Set-Cookie": cookie(
              handle,
              Math.ceil((grant.expires - now()) / 1000),
            ),
          },
        });
      }
      const id = f.get("id") ?? "";
      const start = starts.get(id);
      if (!start || start.expires <= now()) return invalidPair();
      const browser = browserPair(request);
      if (start.browser && (start.browser !== browser || f.has("pair")))
        return invalidPair();
      // The user may already be on the ChatGPT consent tab when Inf opens
      // the browser. Re-check the cookie on focus, never auto-approve.
      if (f.get("check") === "1") {
        if (!browser || f.size !== 2) return failure();
        if (!start.browser) stats.browserStarts++;
        start.browser = browser;
        return new Response(null, { status: 204, headers });
      }
      const chosen = start.browser
        ? browsers.get(start.browser)?.pair
        : digest(f.get("pair") ?? "");
      const grant = chosen ? pairs.get(chosen) : undefined;
      if (f.get("cancel") === "1") {
        stats.cancelled++;
        starts.delete(id);
        if (grant) {
          cancel(grant.device);
          revoked(grant.device);
        }
        return redirect(start, "error", "access_denied");
      }
      if (!grant || grant.expires <= now() || !chosen) return invalidPair();
      starts.delete(id);
      pairs.delete(chosen);
      if (grant.browser) browsers.delete(grant.browser);
      stats.approvals++;
      const code = random();
      codes.set(digest(code), {
        device: grant.device,
        challenge: start.challenge,
        expires: now() + 60000,
      });
      return redirect(start, "code", code);
    }
    if (path === "/dots/oauth/revoke") {
      const f = await form(request);
      const token = f?.get("token");
      if (!token || f?.get("client_id") !== client)
        return failure("invalid_request");
      const device = db.access(token) ?? db.refresh(token);
      if (device) {
        db.revoke(device);
        revoked(device);
      }
      return new Response(null, { status: 200, headers });
    }
    if (path === "/dots/oauth/token") {
      const f = await form(request);
      stats.tokenRequests++;
      if (!f || f.get("client_id") !== client) {
        stats.invalidClient++;
        return failure("invalid_request");
      }
      // The issuer has exactly one resource, public client and redirect.
      // All three were pinned when authorizing the code. Some clients omit
      // repeated values at exchange. Reject any conflicting or empty value.
      if (f.has("resource") && f.get("resource") !== resource) {
        stats.invalidResource++;
        return failure("invalid_target");
      }
      if (f.has("redirect_uri") && f.get("redirect_uri") !== callback) {
        stats.invalidRedirect++;
        return failure();
      }
      if (f.has("scope") && f.get("scope") !== scope) {
        stats.invalidScope++;
        return failure("invalid_scope");
      }
      if (f.get("grant_type") === "authorization_code") {
        const key = digest(f.get("code") ?? "");
        const grant = codes.get(key);
        const verifier = f.get("code_verifier") ?? "";
        if (!grant || grant.expires <= now()) {
          stats.invalidCode++;
          return failure();
        }
        if (
          !/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) ||
          digest(verifier) !== grant.challenge
        ) {
          stats.invalidVerifier++;
          return failure();
        }
        codes.delete(key);
        const issued = issue(grant.device);
        stats.issued++;
        linked(grant.device);
        return issued;
      }
      if (f.get("grant_type") === "refresh_token") {
        const previous = f.get("refresh_token") ?? "";
        const device = db.refresh(previous);
        if (device) return issue(device);
        const replay = db.reused(previous);
        if (replay) {
          db.revoke(replay);
          revoked(replay);
        }
        return failure();
      }
      return failure("unsupported_grant_type");
    }
    return new Response(null, { status: 404 });
  }
  return {
    stats,
    handle,
    cancel,
    sweep,
    pair(device: string) {
      const code = random();
      cancel(device);
      pairs.set(digest(code), { device, expires: now() + 300000 });
      return code;
    },
    resolve(req: Request) {
      const bearer = /^Bearer ([\w-]{43})$/i.exec(
        req.headers.get("authorization") ?? "",
      );
      return bearer ? db.access(bearer[1]) : undefined;
    },
  };
}
