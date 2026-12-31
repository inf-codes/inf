# Git

**Git** (`inf.git`, version `1.0.2`) is an optional Inf V1 plugin for reviewing the selected chat's workspace. The computer that owns the workspace runs the Git reads. Changes opens beside the chat on desktops and tablets. Narrow screens use a sheet. Drag the left edge to resize it, or double-click to reset. Files shares the same width.

## Review a change

1. Open **Changes** in the chat header or press **Ctrl+D** or **Cmd+D**. When the working tree has changes, the summary above the composer also opens the panel. Expand its arrow to jump straight to a file.
2. Start with **Uncommitted changes** for staged, unstaged and untracked files. Use **Compare changes** to see a single commit or compare the current branch with another local branch. A branch comparison shows committed changes from the merge base to HEAD. The summary always describes the working tree.
3. Filter by path, file extension or change type. The path filter matches case-insensitive substrings. For example, `src/,tests/,!generated` includes both folders and excludes paths containing `generated`.
4. Open a file. **Ignore whitespace** folds replacement blocks that differ only in whitespace. Click or tap line numbers to select lines. Shift-click selects a range. **Add to chat** appends a fenced excerpt with its path, comparison and old or new line numbers to the current draft. You decide when to send it. The composer accepts up to 4,096 characters including existing text.
5. Check **Viewed** to mark the displayed revision. Use **Hide viewed** in the file filters to focus on the remaining files. A changed patch needs review again.

## Data and limits

Git uses the public `git.read` operations for branch, status, comparisons and history. It delegates working tree previews to `inf.files/diff` so new text files use the same path and size checks as Files. **Files** handles editing separately. Git has no permission to edit files, change branches, stage, commit, fetch or send chat messages.

The header, summary and panel share status and recent history for the selected workspace. Status refreshes on focus, after Core updates settle and when opening the panel if the last read is more than 1.5 seconds old. Hovering over a file or focusing its row starts a preview of that file. Only the most recent preview is cached in the active chat. Use **Refresh Git changes** to reread history and changes after an external edit. Some files have no line counts. A fraction beside the totals shows how many files have counts.

Core limits history to 100 recent commits and up to 256 local branches. Workspace restrictions can exclude paths or block a preview. The shared diff parser displays large patches as plain text with copying and Viewed still available. Line selection and whitespace folding require a structured diff.

The plugin's own SQLite table stores the workspace ID, comparison, path and patch fingerprint for each Viewed mark. It stores no file contents. The same workspace shares marks across chats. The file list verifies saved fingerprints before hiding reviewed files.

## Tests

From the repository root, run `bun test ./plugins/git/tests`. The tests use an in-memory SQLite database, simulated host responses and the public UI registry. They do not run Git or contact a remote.

Adapted for Inf from the [bb Git plugin](https://github.com/get-bb/bb/tree/main/plugins/git).
