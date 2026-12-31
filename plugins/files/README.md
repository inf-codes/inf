# Workspace files

This TypeScript plugin exposes directory browsing, UTF-8 file editing and
Git review for a registered local workspace. It uses the SDK's `files` and
`git` methods with `files.read`, `files.write` and `git.read`. The plugin
orders directories first and provides an addition preview for untracked
files without staging them.

Choose **Open chat files** in the chat header to open the current workspace
in a resizable panel on the right. Small screens use a sheet. The Files view
loads Monaco from the app and supports **Cmd+S** or **Ctrl+S**. Unsaved drafts
stay in memory per computer and workspace while switching chats. Save before
reloading the app or replacing the plugin.

| Method | Fields in addition to workspaceId           | Result                                                   |
| ------ | ------------------------------------------- | -------------------------------------------------------- |
| list   | path (optional, defaults to workspace root) | Entries with name, path and kind                         |
| read   | path                                        | Path, text content and revision                          |
| write  | path, content, expectedRevision             | Updated text and revision                                |
| branch | none                                        | Current worktree branch name or null for detached HEAD   |
| status | none                                        | Paths and two-character Git status                       |
| diff   | path                                        | Working tree diff against the index or untracked preview |

`branch` returns `{ "branch": "feature/chat" }` for a named branch, including
one with no commits. It never switches branches. Use the chat's `workspaceId`
for every file operation, including when several worktrees share one project.

Supply relative paths using forward slashes. Save with the SHA-256 revision
from the latest read. On `revision_conflict`, keep the draft, reopen the current
file and reconcile the edits before saving again. Writes update existing
files only. The host checks a file lock and revision before writing. The lock
is advisory, so external editors can still write concurrently.

The Unix host walks directories through file descriptors, rejects links and
nested repositories and excludes dotfiles and common credential filenames.
Filename rules cannot classify secrets embedded in otherwise ordinary files.
Limits are 128 KiB per text file, 512 list entries and 256 KiB of Git output.
Git operations use the system Git executable and fixed arguments. Workspaces
with custom filters or config includes are excluded from Git review.
