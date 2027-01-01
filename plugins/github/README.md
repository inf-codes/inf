# GitHub for Inf

Open **GitHub** in the workbench on desktop or a paired phone. The selected computer runs the plugin and sends GitHub requests. This optional plugin is `inf.github` version `1.2.3`.

## Connect

1. Enable GitHub on the computer that owns the workspace. Open **GitHub** to use that computer’s active GitHub CLI account for `github.com`. Check the account on the computer with `gh auth status --hostname github.com`.
2. If prompted, install GitHub CLI on that computer and sign in from a terminal with `gh auth login --hostname github.com`. Reopen Inf after installing the CLI. Select **Check connection** after signing in.
3. If you switch accounts with `gh auth switch`, close and reopen the GitHub page. Wait for writes to finish before switching. Each target lookup checks the active account against the page session. The lookup and the subsequent write are separate CLI processes.

Inf discovers the installed CLI in trusted locations. The plugin runs a fixed `gh api` operation for GraphQL on `github.com`. The query and its variables travel over stdin. GitHub CLI handles authentication locally. No credentials are passed to JavaScript, the paired phone or the relay.

**Optional token override.** On the workspace computer, open **GitHub → Use an access token** (under **Connection** if already connected). Paste a token and select **Save and connect**. The local view writes `github/token` to Secrets and verifies it with GitHub. A rejected token can be replaced here. The form never sends the token in a plugin RPC or to a paired device. Limit access to the repositories you need. Grant read access for browsing and write access for the issues or pull requests you intend to change. Inf binds this secret to the declared `POST https://api.github.com/graphql` endpoint. Other plugins granted `secrets.use:github/token` can use the same secret. This setting always takes precedence, even if the token fails. Remove it and reopen GitHub to resume using the CLI.

## Choose projects

The picker lists Inf projects on the selected computer. It matches each project’s registered workspace to the Git fetch remote named `origin` on `github.com` or `ssh.github.com`. To add a repository, open its checkout as an Inf project on that computer. If a folder is missing, check its origin and refresh. Unavailable checkouts, unsupported hosts and folders without a GitHub origin are skipped. Discovery runs locally with `projects.read`, `workspaces.read` and `git.read`. GitHub receives the repository names and search terms. The picker can display local paths on paired devices.

Choose **All projects** to search across repositories, or search for a project by name, local path or repository. Multiple clones of one repository share a single set of results. GitHub only returns items visible to your account. Search accepts up to 256 repositories and pages through groups of 20 repositories, sorted within each group. Each page contains up to 25 items.

## Use

Switching to Chats or another tool preserves the open item, tab, unsent comment and scroll position in this session. PRs and Issues keep separate filters and pagination. Leaving the connection form clears any unsaved token. Changing computers or GitHub accounts starts a new view.

- Switch between **PRs** and **Issues** and select a status. Search GitHub by title or use qualifiers such as `author:@me`, `label:"good first issue"` and `review-requested:@me`. Use the project selector to set the scope. The server rejects changes to the project scope in search text and checks every result against the selected repositories. Up to 256 characters of search terms are accepted. Merged and closed pull requests have separate filters.
- Select an item to read the description, comments and current labels and assignees. Pull requests also show branches, change counts, mergeability, reviews and changed files. Open the item link for inline review threads or a full diff. The conversation renders GitHub Flavored Markdown without embedded resources or raw HTML. **Checks** lists up to 100 results from the latest commit. **Files** lists changes by path.
- Select **New issue** to submit an issue. **Comment**, **Close**, **Reopen**, and adding or removing a label or assignee apply immediately on GitHub. Each label or assignee change affects one selection. **Done** closes the picker. A merged pull request cannot be reopened.
- Inf preloads the connection, projects and first page of open pull requests for the active computer. It reuses results for up to 30 seconds. **Refresh** fetches current data. The PR table shows checks for the latest commit, mergeability and up to ten requested reviewers plus ten recent reviewers. Comments and reviews start with the newest entries. Item previews include up to five labels, details up to 100. New descriptions and comments accept up to 14,000 characters. Core limits direct HTTPS requests to 64 KiB and responses to 512 KiB. CLI requests have a ten-second timeout. If a change cannot be confirmed, check GitHub before submitting again. The plugin never automatically retries writes.

## Start a chat

Use **Start** on a row or choose the agent action on an item. Select a matching checkout and a configured provider on this computer. Verify the full path and press **Confirm and start**. Inf checks the current origin and workspace again before launching. By default, it requests workspace write access for issue work and read-only access for reviews. The plugin does not clone, switch branches or fetch commits. Make sure both revisions are present locally for a review.

**Freehand** requires a fresh selection and **Allow full access and start** for each launch. Freehand runs commands with your account’s permissions without asking first. Even on a pull request, read-only review is a prompt instruction. Freehand can still change files outside the workspace.

The provider receives a new chat with the item link, title, state, up to 12,000 description characters and, for reviews, the base and head commit IDs. Provider usage may incur charges. The prompt treats GitHub text as untrusted and asks the agent to verify the checkout and avoid publishing changes. Inf keeps the conversation in chat history. The plugin stores only repository, item, workspace, provider and chat identifiers in its own SQLite table. Inf suggests the previous provider for a repository unless it was Freehand. Recent linked chats are available from the item.

## Local checks

From the repository root, with workspace dependencies available, run

```sh
bun test ./plugins/github/tests
bun run --cwd plugins/github typecheck
bun run biome check plugins/github
```

Tests use the public SDK with a simulated Core bridge, CLI and in-memory SQLite. They require no account or GitHub token.

Adapted from the [bb GitHub plugin](https://github.com/get-bb/bb/tree/main/plugins/github) for the Inf V1 TypeScript runtime.
