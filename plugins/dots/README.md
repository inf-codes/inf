# Dots for Inf

Dots (`inf.dots` 1.0.0) is an optional Inf V1 text provider for a personal Dot with an existing messaging room. Each model choice identifies a Dot. The Dot manages its underlying model.

This adaptation follows the [bb Dots reference](https://github.com/get-bb/bb/tree/main/plugins/dots) at `ac5d625`. The reference describes an experimental, undocumented protocol. **The checked-in package has no network destination.** Deployment requires an operator who has a supported, authorized Dots-compatible endpoint and a dedicated credential for their own account. No public OpenAI Dots API, account access or hosted gateway is assumed. A regular model API key or Chat Completions endpoint cannot provide Dot rooms.

## Use Dots

1. Enable **Dots** in **Plugins** on the host computer. In **Settings → Dots**, verify the pinned gateway URL. If the page says **Gateway setup required**, the operator must provision the package first.
2. On the host, save the separate gateway token in **Settings → Secrets** under set `dots` and key `token`. Core supplies it as a bearer token. The plugin checks only its presence and revision. Any other plugin granted the same binding could use it.
3. Choose **Load Dots**, pick an active Dot and press **Connect**. The composer now offers Dots and its list of personal Dots. **Refresh directory** checks for changes. The model picker uses the local directory and performs no remote discovery.
4. Send plain text in a private chat. A Dot can take actions through its own connected services. Only send intended instructions. Each Inf chat stays bound to its first Dot, account and room. Use another chat to switch Dots. Two chats using the same Dot share its existing remote history.
5. In **Settings → Dots**, select a Dot and choose **Load history** to see text from the most recent 20 room messages. Changing the selection here only changes the default after **Save default**. History is read on demand and held in the open settings view.

Paired clients can manage the connection and see the same chats and recent messages. Use a private Inf profile with trusted devices. Inf has no per-chat owner check equivalent to bb's thread readership check.

**Disconnect** clears the directory and default. It leaves local chats, room bindings, the vault entry and remote messages intact. Remove the vault entry separately and revoke credentials at their issuers as needed. Reload the directory and select a Dot after changing the token.

## Operator deployment

The [Bun gateway](gateway/index.ts) runs separately from Inf. Provide the following values through your deployment's secret and configuration management. Never copy browser cookies, session files or credentials from another app.

| Variable                          | Value                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| `DOTS_API_BASE`                   | Explicit authorized HTTPS base URL ending in `/` for the upstream protocol below        |
| `DOTS_ACCOUNT_ID`, `DOTS_USER_ID` | Fixed personal account and its owner, supplied by the service                           |
| `DOTS_ACCESS_TOKEN`               | Operator-supplied bearer credential scoped to that account and authorized for Dots      |
| `DOTS_GATEWAY_TOKEN`              | Separate high-entropy secret for Inf, 32–256 characters from letters, digits and `._~-` |
| `DOTS_PORT`                       | Optional loopback port, default `8794`                                                  |

Run `bun plugins/dots/gateway/index.ts` on your gateway host. The server binds to `127.0.0.1`. Serve only `POST /v1/dots` behind a trusted HTTPS reverse proxy on a public DNS address and port 443. Preserve authorization, allow up to 90 seconds for replies, disable retries and keep credentials and message bodies out of logs. Anyone with the gateway token can read and send messages as this owner. Run a separate gateway and use unique credentials per account.

Before building the trusted Inf catalog, set `DOTS_GATEWAY_URL` to that exact HTTPS URL including `/v1/dots`. In a deployment source copy run

```sh
bun plugins/dots/gateway/pin.ts "$DOTS_GATEWAY_URL"
```

This updates only the copy's [plugin.json](plugin.json), adding `http.request:dots` and the fixed `http.dots` POST declaration bound to `dots/token`. Review the manifest and rebuild the trusted base catalog and matching combined plugin. The host checks endpoint identity against its base catalog. A signed view update alone cannot change it. URLs with credentials, ports, queries, fragments or IP literals are rejected. The plugin never takes a URL or headers from RPC or model input.

## Transport and limitations

- The [adapter](gateway/dots.ts) expects the reference account inventory at `wham/accounts/check`, personal profiles at `tbo` and `tbo/{dot}`, active two-member rooms at `messaging/rooms/{room}`, and GET/POST on their `messages` resource. It pins the account header, checks both participants and refuses redirects. Directory reads are bounded to four pages and 100 Dots.
- Only a direct Inf conversation turn sends a message, limited to 10,000 UTF-16 code units. The turn UUID supplies both `request_id` and `idempotency_token`. The gateway checks the acknowledgement, then polls for the first complete Dot text after that exact owner message for about a minute. A later owner post stops matching. This is chronological matching, so simultaneous conversations can be ambiguous. Check history for delayed or additional replies.
- The provider never uploads local history, fork transcripts, tools or attachments. Core stores normal user and assistant messages. Plugin values hold the directory, account fingerprint, default, token revision, configured flag and room bindings. The provider clears its selection on detected credential loss or rejected room access.
- Cancelling in Inf cannot retract a delivered message or stop remote actions. No automatic replay or retry delivery. If delivery is uncertain, check history before sending a new message.
- No sign-in or token refresh, shared Dots, workspace accounts, automatic history import, background sync, streaming, voice, portraits, reactions, tools, connectors or local file access. Protocol changes can break the adapter.

## Offline verification

From the repository root run `bun test ./plugins/dots/tests`, `bun run --cwd plugins/dots typecheck` and `bun run biome check plugins/dots`. Tests use simulated SDK calls and an injected gateway transport. They require no account, live service or listening socket.
