# Dots for Inf

[Dots](plugin.json) opens a floating conversation with your personal ChatGPT Dot. It uses the Dot’s existing room. Opening it does not create an Inf chat or change the model in an existing one.

## Connect

Use Inf with Core 1.4.0 or later and its matching packaged helper. This integration follows the experimental protocol in [bb Dots](https://github.com/get-bb/bb/tree/847235442a7e9b74685cd1d3a9deafe012a101b0/plugins/dots). See the [license](../BB-LICENSE.md). Availability depends on your ChatGPT account and the service can change independently of Inf.

1. On your computer, open **Settings → Dots → Sign in with ChatGPT** and confirm in your browser. **Use a device code** is also available. Connecting sends no chat message. The helper manages the account credential on that computer.
2. Inf selects the first active personal Dot with an existing room. Use **Default Dot** to choose another. **Refresh directory** updates names, availability and appearance. Inf draws a simplified avatar from each profile’s appearance. Missing traits use local defaults.
3. Click the avatar or **Open chat**. Drag the avatar or the chat header to move it. Resize from any edge or corner. Double-click the top-left handle to reset the size. Minimizing keeps the draft in this window. Inf loads text from the most recent 20 room messages.

**Disconnect** clears the selection and control grant. It leaves the account credential available for **Connect Dots** and does not erase remote history. Use **Switch account** to sign in again. Paired clients with access to the computer can use its connected room. Use a private profile and trusted devices.

## Calls

Click the phone in the chat header to request microphone access. A compact call bar replaces the chat. Click the avatar to reopen the conversation without hanging up. The microphone button mutes your outgoing audio. Use the red phone to hang up. Dialing can play a short local cue only while the window has focus. Hiding or leaving the window silences the cue.

The [WebRTC client](call.ts) carries audio and call events. ChatGPT can request Inf tools separately through an authorized MCP connection. Voice and tool availability depend on your ChatGPT account, device and network.

## Manage Inf

**Settings → Dots → Manage Inf → Allow full access** authorizes the selected Dot to act on this computer without confirmation for each action. The grant survives reload and restart. **Revoke access**, disconnecting and changing Dots stop new actions. Requests already sent and agents already running may continue.

An authorized Dot can create chats, read histories and notes, manage tasks and delegate work to available agents. Agents can run commands, edit files outside a project and incur costs. Inf shows activity and links to confirmed results. Review this scope before granting access.

### Connect ChatGPT for calls

1. On the host computer, choose **Settings → Dots → Manage Inf → Connect ChatGPT** after enabling full access. The button appears when the [Inf broker](../../deployment/dots-mcp/README.md) is available and the local desktop build supports it. The button starts an [experimental handoff](mcp/connector.ts) based on [bb Dots](https://github.com/get-bb/bb/tree/847235442a7e9b74685cd1d3a9deafe012a101b0/plugins/dots). No personal API key is needed.
2. The browser visits `relay.inf.codes` to pair this computer for five minutes and opens [ChatGPT plugins](https://chatgpt.com/plugins). In the same browser and account, select **Plugins → Inf → Connect**. Confirm on `relay.inf.codes` only if you started the request. Wait for **Connected** in Inf.
3. Keep the paired Inf window open. The **MCP** call badge indicates an active link between Inf and the server. Try “Создай чат в Personal и напиши в нём привет и пока”. ChatGPT chooses whether to call a tool or request on-screen confirmation. The tool asks ChatGPT to speak the confirmed outcome in your language. Inf cannot force the Dot to use tools or to speak.
4. **Disconnect ChatGPT** removes the local pairing and requests revocation on a live link. Use **Revoke access** to stop both local orchestration and the paired connector. You can also remove the plugin in ChatGPT.

If you selected **Connect** in ChatGPT first, keep that consent tab open. Start the connection from Inf and switch back to that tab. If you are using another browser or have blocked cookies, expand **Private connection code** in Inf and enter it on `relay.inf.codes` only. Never send it in chat. If ChatGPT says the OAuth callback data is missing, start a new connection and use **Connect** in the browser. Skip creating another plugin if Inf is already listed with the correct URL.

If automatic creation is unavailable and your ChatGPT account supports custom plugins, add the OAuth MCP server `https://relay.inf.codes/dots/mcp` to ChatGPT manually. The plugin catalog can list `search`, `read` and `run` before connecting. All tool calls require authorization.

This grants access to the **ChatGPT account**, including other chats and Dots allowed to use its plugins. The Inf server relays tool arguments and results. The [companion](mcp/device.ts) signs a one-use challenge with a device key held locally. The server sees the public key. It never needs the account's ChatGPT token or the computer's private key.

While paired, Inf sends no control envelopes or voice transcripts into the text room and starts no local transcription for Dots. **MCP offline** leaves the call active while Inf tries to reconnect. If the grant expires, reconnect from Settings. ChatGPT may maintain its own call history.

The [MCP tools](control/tools.ts) expose `search`, `read` and `run` over [OAuth](https://developers.openai.com/plugins/build/auth). Every action uses the same validated Inf dispatcher and live grant checks. For a new chat with an initial message, `run` with `action=start` returns the actual `chatId` and `turnId`. The latter confirms submission. Use `read` with `action=wait` to check the agent's result. Each write needs a unique `operationId`. Repeat deliveries with the same ID are blocked for that grant across reconnects and restarts. A new ID is a separate request. Inspect the chat after an uncertain result.

### Control through the text room

Without a paired connector, full access uses the personal Dot room for control requests and results. Other clients can display the underlying messages, including JSON. During a call in this mode, Inf forwards finalized user speech as text to that room. This includes ordinary conversation. Inf can use final input captions when supplied by the call, or an installed local speech model on the calling computer. The local path uses the existing microphone track, without downloading a model or using cloud transcription. The first transcript source to deliver a final utterance owns that call.

- **Inf via chat** means spoken requests can use the text bridge. **Text result only** means the result appears in Inf and is not injected into the audio stream. The voice reply alone does not confirm execution.
- **Voice only** means there is no active transcript path yet. If captions are unavailable, install a compatible local speech model in Inf on the computer and start another call. Without a grant you can still chat and call normally.
- To try delegation, say “Создай чат в Personal и напиши в нём привет и пока”. Check the result link, then open the Personal chat to verify the message. A live Dot may respond conversationally instead of requesting tools.

### How Inf checks actions

The [voice bridge](control/voice.ts) accepts completed user input only. It ignores partial and assistant transcripts. Each utterance gets a new request UUID. The [room client](room.ts) binds the call and utterance IDs to the connection and chosen Dot. The [plugin server](server.ts) reserves a digest and request ID before posting. The most recent 1,024 claims are persisted without the audio or transcript. A repeated delivery with the same IDs is skipped across reconnects. A newly spoken command with a new utterance ID is a new request.

The [orchestrator](control/orchestrator.ts) serializes spoken requests in the same room as text. It checks the acknowledged owner message, exact request, expiry, command schema, current grant and [available actions](control/actions.ts). A step accepts at most six actions. Each follow-up sends actual results with a fresh UUID, up to 16 steps. Returned chat and turn IDs come from Inf. Old room history never authorizes a new action. Uncertain writes are not retried automatically. Check Inf before repeating a command if a response was lost.

## Optional HTTP deployment

The [Bun gateway](gateway/index.ts) runs separately from Inf. Provide the following values through your deployment's secret and configuration management. Never copy browser cookies, session files or credentials from another app.

| Variable                          | Value                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| `DOTS_API_BASE`                   | Explicit authorized HTTPS base URL ending in `/` for the upstream Dots protocol         |
| `DOTS_ACCOUNT_ID`, `DOTS_USER_ID` | Fixed personal account and its owner, supplied by the service                           |
| `DOTS_ACCESS_TOKEN`               | Operator-supplied bearer credential scoped to that account and authorized for Dots      |
| `DOTS_GATEWAY_TOKEN`              | Separate high-entropy secret for Inf, 32–256 characters from letters, digits and `._~-` |
| `DOTS_PORT`                       | Optional loopback port, default `8794`                                                  |

Run `bun plugins/dots/gateway/index.ts` on your gateway host. The server binds to `127.0.0.1`. Serve only `POST /v1/dots` behind a trusted HTTPS reverse proxy on a public DNS address and port 443. Preserve authorization, allow up to 90 seconds for replies, disable retries and keep credentials and message bodies out of logs. Anyone with the gateway token can read and send messages as this owner. Run a separate gateway and use unique credentials per account.

Before building the trusted Inf catalog, set `DOTS_GATEWAY_URL` to that exact HTTPS URL including `/v1/dots`. In a deployment source copy run

```sh
bun plugins/dots/gateway/pin.ts "$DOTS_GATEWAY_URL"
```

This updates only the copy's [plugin.json](plugin.json). It selects the HTTP server entry, removes the local companion and account permissions and adds the fixed `http.dots` POST declaration bound to `dots/token`. Review the manifest and rebuild the trusted base catalog and matching combined plugin. The host checks endpoint identity against its base catalog. A signed view update alone cannot change it. URLs with credentials, ports, queries, fragments or IP literals are rejected. The plugin never takes a URL or headers from RPC or model input. Both variants use one fixed transport, with no automatic fallback or replay. Reconnect after switching distributions. The HTTP variant supports floating text chat only.

## Verification

Run `bun test ./plugins/dots/tests` for the adapters, voice event filters, control protocol, simulated dialing, OAuth and multi-user broker. After `bun run build:core`, run `bun test ./apps/core/tests/dots.test.ts ./packages/ui-runtime/tests/dots.browser.ts` with Chrome installed. The [browser test](../../packages/ui-runtime/tests/dots.browser.ts) uses an isolated Core profile, a simulated Dot, a local echo provider and two WebRTC peers. It blocks speaker output and replaces the microphone before dialing.

The native MCP case exercises the button, the browser consent form, a real loopback broker, the live dispatcher and the confirmed Personal chat and message. Only ChatGPT's tool decisions and the call participants are simulated. The test replays the operation ID, interrupts the link and reloads the desktop. It checks that no extra text messages or local speech requests occurred.

The text bridge case injects a final input caption. To exercise local speech detection and transcription, set `INF_DOTS_SPEECH` to a test directory with a synthetic Russian recording of the example above in `speech.m4a` and an installed `speech-models/parakeet-tdt-0.6b-v3-int8.gguf`. Set `INF_DOTS_CAPTURE` to an existing output directory to write the test receipts and screenshots. With Playwright WebKit installed, run the same case on WebKit using

```sh
INF_DOTS_WEBKIT=1 bun test ./packages/ui-runtime/tests/dots.browser.ts -t 'native MCP|floating Dot bridges'
```

In the WebKit test only, both peers use a single bundled loopback transport. These checks cover actual chat creation and message delivery in Inf, including duplicate replay. They do not contact a personal Dot.
