# Inf MCP for ChatGPT and Dots

Run this service on the Linux host serving `relay.inf.codes`. It shares the TLS virtual host with [Relay v1](../relay/README.md) and has a separate process, port, Compose project and database. Existing relay and site workflows do not publish it. The public MCP URL is `https://relay.inf.codes/dots/mcp`. Users pair their own Inf window through **Settings → Dots → Manage Inf → Connect ChatGPT**. They need a compatible ChatGPT account and no API key.

## Trust boundaries

- The [broker](../../plugins/dots/mcp/server.ts) listens on `127.0.0.1:7768`. Only nginx should be reachable remotely. Run one instance. Live WebSockets, in-flight operations, pending authorizations and pairing codes belong to that process.
- Treat this host as a trusted processor. It handles commands, chat and note contents, results and OAuth bearer credentials in memory. Keep request bodies, authorization headers, WebSocket frames, query strings and callback locations out of logs, traces and analytics. The host needs no ChatGPT credentials or access to a user's Inf profile.
- The [OAuth server](../../plugins/dots/mcp/oauth.ts) accepts the pinned ChatGPT public client and redirect URI, PKCE S256 and the Inf resource and scope. Pairing requires an explicit browser approval and a live device that proved possession of its own key. A browser handoff removes the pairing key from the fragment, posts it to the same origin and sets a five-minute, host-only, HttpOnly, SameSite=Lax cookie with a fresh opaque handle. ChatGPT starts its own OAuth flow in the browser. The approval is bound to the same handle. An existing ChatGPT approval tab checks for the handle when refocused. Users with a different browser can enter the one-time pairing code manually. Approval consumes the pairing, then returns an authorization code that expires in one minute. OAuth pins the resource and callback at authorization. If repeated at token exchange, the values must match exactly.
- The anonymous MCP response contains only static server and tool metadata. All `tools/call` requests, including `search`, require a valid account grant. Supplied invalid bearer credentials fail closed even for discovery.
- The `grants` volume contains public device keys, timestamps and digests of bearer tokens, rotated refresh tokens and reserved write IDs. Access tokens last an hour. Refresh rotates both tokens and extends the grant by 30 days. Reusing an old refresh token revokes that device's grant. The signing key stays in the Inf profile. OAuth allows the ChatGPT account to use Inf beyond a single Dot or call.
- A write reserves its `operationId` for the grant before dispatch. Reservations expire after 30 days or on grant removal. The server never retries an uncertain write. A client that generates a fresh ID submits a new operation. After a lost response inspect the destination in Inf before sending another write.

## Prepare and verify

Use the [same host and rootless Docker setup as Relay](../relay/README.md#configure-rootless-docker-once). Confirm port 7768 is free, Docker host networking reaches the host loopback interface and the existing certificate covers `relay.inf.codes`. Run these checks from the repository root with Bun and Docker Compose.

```sh
bun test ./plugins/dots/tests/mcp.test.ts ./plugins/dots/tests/mcp-sessions.test.ts
bun run --cwd plugins/dots typecheck
export DOTS_MCP_TAG="$(git rev-parse --short=12 HEAD)"
docker compose -f deployment/dots-mcp/compose.yaml config --quiet
docker compose -f deployment/dots-mcp/compose.yaml build
```

The [image](Dockerfile) runs as the unprivileged Bun user with a read-only root filesystem. The data volume is initialized from its private directory. Use a unique tag for each reviewed release and preserve the prior image and volume. Never load a stale grant database onto a live service. Doing so could restore revoked grants or forget write reservations.

## Publish on the relay host

From a reviewed checkout start the single broker and check it before exposing routes. Use the same Docker context and tag as the build.

```sh
docker compose -f deployment/dots-mcp/compose.yaml up -d --no-build --wait
docker compose -f deployment/dots-mcp/compose.yaml ps
bun deployment/dots-mcp/check.ts
```

As the host administrator, install the two nginx snippets. Check for conflicting OAuth metadata, location rules and inherited response headers first. Load the limit zones and pairing cookie map once at `http` scope. The map passes only the Inf pairing cookie. Keep other cookies and arbitrary request headers outside the upstream.

```sh
install -m 0644 deployment/dots-mcp/nginx/dots-zones.conf /etc/nginx/conf.d/inf-dots-zones.conf
install -m 0644 deployment/dots-mcp/nginx/dots.conf /etc/nginx/snippets/inf-dots.conf
```

Add the include alongside the existing `/v1` include in the HTTPS server for `relay.inf.codes`. Preserve the exact Origin, HTTP authentication challenge and same-origin referrer policy on the approval form. Disable upstream retries, caching, response rewriting and request logging on every proxy in the path.

```nginx
include /etc/nginx/snippets/inf-dots.conf;
```

Validate and reload nginx. The [route check](check.ts) reads health and OAuth metadata, confirms public discovery of the three OAuth-protected tools, checks for a 401 on an anonymous search request and closes a fresh socket after its challenge. It never signs in or executes a user action.

```sh
nginx -t && systemctl reload nginx
bun deployment/dots-mcp/check.ts https://relay.inf.codes
```

Publish the matching desktop build with the connection policy in [tauri.conf.json](../../apps/desktop/src-tauri/tauri.conf.json), its bundled helper and the [Dots plugin](../../plugins/dots/README.md). A view-only update cannot change the installed app's connection policy or helper. The local settings page checks the public health endpoint before offering a first connection.

Use a dedicated test profile to confirm browser consent, approval, a single Personal chat and message with matching IDs, reconnect and revocation. Verify ChatGPT account eligibility and voice behavior separately. ChatGPT chooses whether to call a tool, ask for confirmation or speak a result. The browser test uses a simulated ChatGPT client and a silent call.

### Verify the public broker with a synthetic profile

After `bun run build:core`, an operator can run the silent [desktop test](../../packages/ui-runtime/tests/dots.browser.ts) against the pinned public deployment. The default test stays on loopback. The opt-in command below uses a synthetic account, loads the real consent form, exchanges the test authorization with the broker, runs a local echo task through MCP, reconnects and revokes that test grant. It never follows the redirect to ChatGPT. It needs Chrome or, with `INF_DOTS_WEBKIT=1`, Playwright WebKit.

```sh
INF_DOTS_MCP_PUBLIC_TEST=1 bun test ./packages/ui-runtime/tests/dots.browser.ts -t 'native MCP'
```

## Troubleshoot pairing

From the relay host, `curl -fsS http://127.0.0.1:7768/internal/stats` shows aggregate counters since the latest restart. Keep this loopback path out of nginx. It contains no account names, addresses, tokens, arguments or message content. Counts include test clients and cannot identify individual users.

- `browserPrepares` counts browser handoffs. `starts` counts valid authorization requests and `browserStarts` counts requests associated with a prepared browser. A manual code works without a browser handle.
- `approvals` precedes the callback. If it increases without a token request, start OAuth from the Inf plugin inside the same ChatGPT browser session. `issued` counts successful initial exchanges. Check the invalid field counters if the exchange fails.
- `publicLists` and `authenticatedLists` count discovery. `toolCalls` counts authorized requests including failures and retries. Verify the resulting chat and turn in Inf before reporting success.

## Restart and rollback

Use `docker compose -f deployment/dots-mcp/compose.yaml stop` to suspend the service. In an incident, disable the Dots include in the HTTPS server and validate the nginx configuration before reloading. The existing `/v1` service can stay online. For a compatible rollback set `DOTS_MCP_TAG` to the previously reviewed image tag, keep the same volume and run the start and verification commands again. Avoid downgrades that skip revocation or replay checks.

A restart drops in-flight authorization codes and sockets. Users with an existing valid grant reconnect automatically when Inf is open. Pending browser approvals need a fresh click. If the grant store is lost, start with a fresh store and require users to reconnect. Running agents can continue after an interruption or revocation.
