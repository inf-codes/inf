# Dots for Inf

Dots (`inf.dots`) is an optional Inf V1 text provider for a personal Dot with an existing messaging room. Each model choice identifies a Dot. The Dot manages its underlying model.

This adaptation follows the [bb Dots reference](https://github.com/get-bb/bb/tree/main/plugins/dots) at `ac5d625`. The reference describes an experimental, undocumented protocol. **You need an authorized Dots-compatible service and a dedicated credential for your personal account.** A regular model API key or Chat Completions endpoint cannot provide Dot rooms. Never copy browser cookies, session files or credentials from another app.

## Connect

1. Enable **Dots** in **Plugins**. Open **Settings → Dots** and choose **Connect Dots**. Inf reads the list of personal Dots and selects the first active one. Connecting sends no messages. If all Dots are paused or none have a room, activate a Dot in your service and refresh the directory.
2. On first use, enter your service credentials on the host computer and choose **Save and connect**. You can paste the account JSON into any field to fill all four fields. If your operator supplies a gateway, check the displayed URL and enter its separate gateway token instead. Your token stays on the host when you use a paired device.
3. Dots is now available in the composer. Change **Default Dot** and choose **Save default** to override the automatic selection. **Refresh directory** preserves that choice while the same Dot and room remain available. Opening Settings or the model picker never contacts the Dots service.

A service can provide the following JSON with its own values. The base URL must use HTTPS. The manual form adds the final slash if necessary.

```json
{
  "base": "https://your-service.example/",
  "account": "PERSONAL_ACCOUNT_ID",
  "user": "ACCOUNT_USER_ID",
  "access": "SERVICE_ACCESS_TOKEN"
}
```

Inf stores new credentials in the host's local vault under `dots/account` or `dots/token` for a pinned gateway. A trusted plugin with permission for the same binding may also use it. If the account binding has never been set, the built-in companion can still read an existing owner-only `~/.config/inf/dots.json` (regular file with mode `0600` and no links). Removing a saved account prevents fallback to that file.

Use a macOS or Linux host with Core 1.4.0 or later and its matching packaged helper. Inf ships the [TypeScript integration](service.ts) with the app. A plugin update alone cannot add the helper to an older installation. No CLI installation or restart is needed to connect an account.

## Use Dots

Send plain text in a private chat. A Dot can take actions through its own connected services. Only send intended instructions. Each Inf chat stays bound to its first Dot, account and room. Use another chat to switch Dots. Two chats using the same Dot share its existing remote history.

In **Settings → Dots**, select a Dot and choose **Load history** to see text from the most recent 20 room messages. History is read on demand and held in the open settings view.

Paired clients can manage the connection and see the same chats and recent messages. Use a private Inf profile with trusted devices. Inf has no per-chat owner check equivalent to bb's thread readership check.

**Disconnect** clears the directory and default. It leaves local chats, room bindings, credentials and remote messages intact. Revoke credentials at their issuers as needed. Choose **Connect Dots** to reconnect. To switch accounts, disconnect and choose **Edit credentials**.

## Optional HTTP deployment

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

This updates only the copy's [plugin.json](plugin.json). It selects the HTTP server entry, removes the local companion and account permissions and adds the fixed `http.dots` POST declaration bound to `dots/token`. Review the manifest and rebuild the trusted base catalog and matching combined plugin. The host checks endpoint identity against its base catalog. A signed view update alone cannot change it. URLs with credentials, ports, queries, fragments or IP literals are rejected. The plugin never takes a URL or headers from RPC or model input. Both variants use one fixed transport, with no automatic fallback or replay. Open a new chat when switching between variants.

## Transport and limitations

- The [adapter](gateway/dots.ts) expects the reference account inventory at `wham/accounts/check`, personal profiles at `tbo` and `tbo/{dot}`, active two-member rooms at `messaging/rooms/{room}`, and GET/POST on their `messages` resource. It pins the account header, checks both participants and refuses redirects. Directory reads are bounded to four pages and 100 Dots.
- Only a direct Inf conversation turn sends a message, limited to 10,000 UTF-16 code units. The turn UUID supplies both `request_id` and `idempotency_token`. The gateway checks the acknowledgement, then polls for the first complete Dot text after that exact owner message for about a minute. A later owner post stops matching. This is chronological matching, so simultaneous conversations can be ambiguous. Check history for delayed or additional replies.
- The provider never uploads local history, fork transcripts, tools or attachments. Core stores normal user and assistant messages. Plugin values hold the directory, account fingerprint, default, token revision, configured flag and room bindings. The provider clears its selection on detected credential loss or rejected room access.
- Cancelling in Inf cannot retract a delivered message or stop remote actions. No automatic replay or retry delivery. If delivery is uncertain, check history before sending a new message.
- No sign-in or token refresh, shared Dots, workspace accounts, automatic history import, background sync, streaming, voice, portraits, reactions, tools, connectors or file attachments. Protocol changes can break the adapter.

## Offline verification

Run `bun test ./plugins/dots/tests` for the provider and adapter tests. After `bun run build:core`, run `bun test ./apps/core/tests/dots.test.ts ./apps/core/tests/plugin-bridges.test.ts ./packages/ui-runtime/tests/dots.browser.ts` for Core and Chrome coverage. These tests use isolated profiles and synthetic service responses. They require no account or live Dots service.
