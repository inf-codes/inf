# Chat search skill

This server plugin pairs a [skill](skills/find/SKILL.md) with one [TypeScript method](server.ts). It reads up to ten matching active chat titles on the selected computer. It has no access to messages.

Run `bun run build:core` and `bun test ./apps/core/tests/plugin-skills.test.ts` from the repository root to exercise the example in a temporary profile. The test uses a local provider fixture and makes no model requests.

For a local bundled build, place a copy of this directory under `plugins/`, rebuild the server catalog with `bun run build:plugins` and launch Core using that catalog. Use a test profile or sample chats. Sending a request to a configured provider shares the selected Markdown and matching titles with that provider.

Type `$example.chats:find invoice` in the composer. The provider receives a tool for `find` with the [declared input schema](plugin.json) on this turn. Core checks that `query` is a string and rejects unknown fields. Remove `method: find` from the skill header to deliver instructions alone.

The same files can accompany a React entry in a [combined release](../../packages/plugin-sdk/README.md#release-a-server-and-ui-together).
