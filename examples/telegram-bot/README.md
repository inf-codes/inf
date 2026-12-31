# Optional Telegram poller

This example receives plain text from one Telegram user in their private chat with a bot and starts turns through `inf.conversation/send`. It never posts replies to Telegram. It ships outside the desktop catalog and starts with an empty route.

1. Copy the example to a private directory under `plugins/` in a trusted checkout. Keep private route details out of source control.
2. In the copy's `route.ts`, set the numeric Telegram sender ID and the existing destination chat ID. Leave the local notebook (`inf.provider-notes`) selected while trying it. Switching to another provider may send text to a model or incur costs.
3. Run `bun run build:plugins` and open the resulting local catalog with Core. Use exactly one polling node per bot. This worker uses [Telegram getUpdates](https://core.telegram.org/bots/api#getupdates), which cannot share a bot with a webhook.
4. Provision the bot token from a trusted local client through `secrets.set` for plugin `example.telegram-bot`, set `bot`, key `token`. Never place the token in the URL template, shell arguments, route, settings or regular plugin storage. As soon as both the route and secret exist the next scheduled job may contact Telegram.
5. Inspect `plugin info example.telegram-bot` and `plugin example.telegram-bot status` with the [local CLI](../../packages/plugin-sdk/README.md#invoke-a-method). The job runs every 30 seconds. The public `poll` method queues a manual run. Inspect `jobs.list` for outcomes.

Each poll processes up to ten updates. The worker saves a revision-checked offset in its private SQLite values after ignoring an update or submitting its turn. A busy chat defers that update and later ones. A crash between submission and checkpoint reuses the same operation ID. The first run may consume pending updates. Telegram retains them for a limited time, so long outages or a blocked destination can cause missed messages. Use a separate profile or plugin ID for another bot.

[Local tests](../../apps/core/tests/bot.test.ts) exercise the worker with synthetic updates and a simulated checkpoint failure. The HTTP tests use in-memory fixtures. They do not prove compatibility with a live account.
