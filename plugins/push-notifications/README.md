# Push Notifications

Get a private alert when an agent finishes a turn, needs an answer or approval, or stops with an error. Open an alert to focus Inf and go to its chat. An alert never answers a question or approves an action.

## Set up a device

1. Enable Push Notifications on the computer that runs your chats.
2. Open **Settings → Push Notifications**. Enable the channels you want on this computer.
3. Choose **Allow notifications** on each device. If a phone already has permission, choose **Register this device**. You can remove a registered phone from any connected client.
4. Use **Send test notification** to queue one alert for this device. The operating system controls whether you see or hear it.

Browsers need a secure context and the Notification API. Keep the tab or desktop app open. The desktop app uses its native notification bridge when available. A mobile WebView only uses Expo. Your computer and its scheduler must keep running for delivery to a closed mobile app. The mobile app must be built with a configured Expo project and push credentials. Android also needs its Google services configuration.

## Choose which chats to follow

Use the bell in an unarchived chat header. **All activity** includes completed turns, questions, approvals and errors. **Needs input only** skips completions. **Muted** silences the chat. **Default** removes the override.

All channels start enabled. The default level is All activity. Turns initiated by Inf Control default to Needs input only. You can change both defaults in Settings. An explicit chat level wins. Inf V1 exposes the initiating plugin chain but no chat ancestry, so there is no inherited mute across a tree of chats.

**Notify the device you’re using first** starts off. When enabled, channels used in the last two minutes get the first alert. Other channels wait five seconds for a delivery acknowledgement. If one arrives, they wait until 90 seconds after the initial alert and skip any chat already read.

## Delivery and privacy

- The workbench overlay watches the selected computer. It reports focus and checks for changes every five seconds and on chat changes. Focus expires after 25 seconds without a check-in. Opening a chat in a visible, focused window clears outstanding alerts across devices. The app also reconciles dismissals on reconnect. Background dismissal on a phone depends on OS support.
- Core exposes the latest turn per chat. The plugin checks chat update times, combines changes over two seconds and suppresses archived or deleted chats, copied history, cancelled and interrupted turns. It does not import history from before installation. If several turns change between checks, only the latest state can be observed. The mobile fallback job runs every 30 seconds. Delivery may take longer if the computer is asleep or the worker queue is busy.
- The server assigns one random ID to each notice. Browser tabs coordinate with Web Locks when available and remember recent IDs locally. Expo sends are claimed in SQLite before the request. An ambiguous timeout is never automatically resent. The worker checks receipts after 15 minutes and removes invalid registrations.
- Notification text comes from fixed templates. The plugin never includes titles, prompts, answers, command lines or error details. It stores registration tokens in the computer’s private plugin SQLite database. Only registration IDs and dates are shown to clients. Expo receives the destination token, generic alert text, kind and opaque notice, node and chat IDs. The send and receipt URLs are fixed by the manifest.
- Each computer supports up to 32 mobile registrations. Notices and pending receipt lookups expire after 24 hours. Removing a phone stops future sends from this computer. You can also revoke notification permission in system settings.

## Plugin API

The plugin ID is `inf.push-notifications`. Use `status` with an optional `chatId` to read preferences, registration summaries and outstanding notices. Use `configure` with `field`, `value` and the current `expectedRevision` to change one setting. Use `level` with `chatId` and `level` set to `inherit`, `all`, `input-only` or `muted`.

A plugin with the matching RPC permission can call `notifications.send` with `chatId` and a unique `operationId` for a generic update in a chat that has a turn. Reusing the operation ID while the notice is retained does not send another alert. The result reports whether an alert was queued. Use `read` with the notice `id` to clear it. The `received` method confirms delivery without marking a chat read.

## Local checks

Run `bun test ./plugins/push-notifications/tests` and `bun run --cwd plugins/push-notifications typecheck` from the repository root. Tests use an in-memory SQLite database, simulated device APIs and a fake Expo transport. They send no live notifications.
