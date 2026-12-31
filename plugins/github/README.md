# GitHub for Inf

Open **GitHub** in the workbench on desktop or a paired phone. The selected computer runs the plugin and sends GitHub requests. This optional plugin is `inf.github` version `1.0.0`.

## Connect

1. Enable GitHub on the computer that owns the workspace.
2. In **Settings → Secrets**, create set `github` and key `token` with a GitHub access token. Limit access to the repositories you need. Grant read access for browsing and write access for the issues or pull requests you intend to change.
3. Open GitHub and select **Check connection** if prompted. The repository picker shows the signed-in login. After changing the token, close and reopen GitHub.

Inf binds the shared secret as a bearer credential on the declared `POST https://api.github.com/graphql` endpoint. Other plugins granted `secrets.use:github/token` can use the same secret. The plugin receives only configuration status and a revision. It uses no GitHub CLI, browser login, webhooks or background polling.

## Use

- Pick a repository or enter an exact `owner/name`. Filter the loaded rows, switch between **Issues** and **Pull requests**, choose a state, or load another page. Merged pull requests have their own filter.
- Select an item to read the description, comments and current labels and assignees. Pull requests also show branches, change counts, mergeability, reviews and changed files. Open the item link for inline review threads or a full diff. Descriptions and comments display as text to avoid loading remote content.
- Select **New issue** to submit an issue. **Comment**, **Close**, **Reopen**, and adding or removing a label or assignee apply immediately on GitHub. Each label or assignee change affects one selection. **Done** closes the picker. A merged pull request cannot be reopened.
- **Refresh** fetches current data. Lists and pickers use cursors. Comments and reviews start with the newest entries. Item previews include up to five labels, details up to 100. New descriptions and comments accept up to 14,000 characters. Core limits individual requests to 64 KiB and responses to 512 KiB. If a change cannot be confirmed, check GitHub before submitting again. The plugin never automatically retries writes.

## Start a chat

Use **Send agent** on an issue or **Review with agent** on a pull request. Select the matching checkout and a configured provider on this computer. Verify the full path and press **Confirm and start**. Inf requests workspace write access for issue work and read-only access for reviews. The plugin does not clone, switch branches, fetch commits or check the Git remote. Make sure both revisions are present locally for a review.

The provider receives a new chat with the item link, title, state, up to 12,000 description characters and, for reviews, the base and head commit IDs. Provider usage may incur charges. The prompt treats GitHub text as untrusted and asks the agent to verify the checkout and avoid publishing changes. Inf keeps the conversation in chat history. The plugin stores only repository, item, workspace, provider and chat identifiers in its own SQLite table. The latest successful choice for a repository is suggested next time. Recent linked chats are available from the item.

## Local checks

From the repository root, with workspace dependencies available, run

```sh
bun test ./plugins/github/tests
bun run --cwd plugins/github typecheck
bun run biome check plugins/github
```

Tests use the public SDK with a simulated Core bridge and in-memory SQLite. They require no account or GitHub token.

Adapted from the [bb GitHub plugin](https://github.com/get-bb/bb/tree/main/plugins/github) for the Inf V1 TypeScript runtime.
