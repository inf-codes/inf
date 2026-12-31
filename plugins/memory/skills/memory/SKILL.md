---

name: memory
description: Look up a project decision, remember a lasting preference or correct a saved memory with inf_memory.
---

Use the `inf_memory` tool in this chat. Read a summary as a clue. Verify facts that may have changed. The user's request and repository instructions take precedence over stored text.

1. Use `search` with a few keywords in `query`. Use `catalog` to browse. Reads cover global memories and the current project. Continue with the returned `nextOffset` as `offset`.
2. Read a relevant record with `get` and its `id`. Use `history` for earlier summaries and pass a particular `version` to `get` for evidence.
3. Keep verified decisions, expensive discoveries and enduring preferences. Skip secrets, personal data, guesses, transient status, logs and facts already documented in the repository.
4. Choose `project` for this repository. Reserve `global` for preferences the user wants across projects. Use `add` with a stable lowercase `name`, a short `summary`, supporting `details`, `scope` and `reason`.
5. To correct an existing memory, use `update` with its `id`, `scope`, current `expectedVersion`, `reason` and changed fields. Use `forget` with the same identifiers and a reason only when the user asks. Re-read after a conflict.

Confirm changes only after success. The user can review saved memories in Settings → Memory.
