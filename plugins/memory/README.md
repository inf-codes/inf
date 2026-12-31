# Memory

Memory is an optional Inf plugin for sharing durable facts across chats and providers on one computer. Enable **Memory** in Plugins, then open **Settings → Memory** on your computer or paired phone.

- Select **Add memory** and choose a project or **Global**. Project memories follow the project across worktrees. Global preferences apply to every project on that computer.
- Write a short summary that makes sense on its own. Put evidence and caveats in **Details**. Pin a memory to put it near the top of the next turn's catalog.
- Search by name, kind, tag, summary or details. Choose a row to edit it or inspect **History**. A concurrent change requires reviewing the newer version before saving.
- **Forget** removes the entry and its history from search, tool reads and future catalogs. Confirm the choice in the editor. Older revisions remain in the plugin database.

Try asking “Remember for this project that generated files must be rebuilt from the schema” or “What do you remember about the schema?” The optional `$inf.memory:memory` skill explains the workflow.

## What agents receive

At the start of a turn, Core supplies the chat, workspace, project and turn IDs to the private `context` method. A single read returns up to 3,900 characters of global and current-project summaries, with names and IDs for follow-up. Pinned entries come first, then project entries, importance and recent edits. Only complete lines are included. An empty store contributes no text.

The `inf_memory` tool uses the live chat to resolve the current project. Its arguments cannot select another project. Reads default to `all`, which combines global and current-project memories. Use `scope` to narrow a read to `global` or `project`.

| Action    | Arguments and result                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| `catalog` | Lists summaries.                                                                                               |
| `search`  | Requires `query`. Matches any of the first 12 distinct keywords. More matching terms rank higher.              |
| `get`     | Requires `id`. Returns details, reason and source. Pass `version` to inspect an earlier revision.              |
| `history` | Requires `id`. Lists revision summaries, newest first.                                                         |
| `add`     | Requires `scope`, `name`, `summary`, `details` and `reason`.                                                   |
| `update`  | Requires `scope`, `id`, `expectedVersion`, `reason` and at least one changed field. Name and scope stay fixed. |
| `forget`  | Requires `scope`, `id`, `expectedVersion` and `reason`.                                                        |

Use `nextOffset` as `offset` for another page of up to 20 results. Every write needs an explicit `project` or `global` scope. The name is a unique slug within that scope, up to 80 characters. Summaries allow 400 characters, details 16,000 and reasons 500. Optional fields include `kind`, up to 20 slug tags, `importance` from 0 to 100 and `pinned`.

## Data and privacy

Memory uses its own SQLite database in the selected computer's Inf profile. The settings page uses `review`, `get`, `history`, `save` and `forget` RPCs. The plugin reads chat and workspace metadata to resolve the tool's scope and checks new project selections against the computer's projects. It does not read chat transcripts, files, provider memory stores or credentials.

Summaries go to the active provider. Details requested by an agent may also appear in chat activity. Forgetting a memory cannot remove copies already sent to a provider or saved in previous chats. Keep secrets and sensitive data out of every field. The plugin rejects common credential formats, hidden controls and prompt injection patterns, but the checks cannot catch everything.

Search uses normalized, case-insensitive substring matching in SQLite. The Inf storage sandbox disallows the virtual tables and triggers used for full-text search in the [BB Memory reference](https://github.com/get-bb/bb/tree/main/plugins/memory). This adaptation uses the Inf provider tool, read-only context hook and settings page.

## Local checks

From the repository root, run `bun test ./plugins/memory/tests` and `bun run --cwd plugins/memory typecheck`. The tests use in-memory SQLite and synthetic chat and project metadata.
