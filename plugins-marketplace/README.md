# Plugin directory

[marketplace.json](marketplace.json) lists plugin IDs and public GitHub repositories.
The app bundles the directory. Each plugin owns its listing in `plugin.json`.
Adding a repository grants no permissions and runs no plugin code.

The [official distribution](official/index.json) on `main` is separate from
community listings. The index and its content-addressed package are signed
release files. Preserve their exact bytes and use the
[publishing guide](../packages/ui-runtime/README.md#publish-official-plugins)
for updates.

A plugin with a server and UI has one directory entry, one ID and one version.
See the [combined release guide](../packages/plugin-sdk/README.md#release-a-server-and-ui-together)
and [Inf Control](../plugins/inf-control/plugin.json) for the manifest and signing workflow.

## Add a plugin

Open a [plugin issue](https://github.com/inf-codes/inf/issues/new?template=plugin.yml)
or send a pull request adding one entry to the `plugins` array.

```json
{
  "id": "alice.notes",
  "repository": "https://github.com/alice/example-notes"
}
```

Use the plugin's unique manifest ID prefixed by the GitHub owner in lowercase.
The `inf.` namespace belongs to the bundled plugins. Use a repository URL
without a branch, file path or `.git` suffix. Keep the source, releases and
installation instructions in the linked repository.

Run `bun run market:check` to validate the list offline.

## Write the listing

Put `plugin.json` in the root of the repository's default branch. The ID
must match the directory entry. Include a name or description for the card.
The following example shows the display fields alongside a server entry.

```json
{
  "id": "alice.notes",
  "version": "1.0.0",
  "name": "Project notes",
  "description": "Pin notes to the current workspace.",
  "author": "Alice",
  "category": "Projects",
  "keywords": ["notes", "pin"],
  "usage": "Choose Notes in the sidebar and select New note.",
  "icon": "art/icon.svg",
  "screenshots": ["art/notes.webp"],
  "readme": "README.md",
  "entries": { "server": "server.js" },
  "methods": ["list"],
  "permissions": ["db.own"]
}
```

Use repository-relative file paths. The client links to the README on GitHub.
For localized screenshots, supply a language map such as
`{"en":["art/en.webp"],"ru":["art/ru.webp"]}`. The viewer tries the full
locale, language, English and finally the first available group.

When Plugins opens, the client fetches the root manifest from GitHub
(`HEAD/plugin.json`, up to 128 KiB). It caches validated fields for an hour.
**Check for updates** also refreshes listings. If GitHub is unreachable or
the manifest fails validation, the client shows cached details up to 30 days
old or just the repository link. The manifest cannot enable installation.
Package offers and their permissions come from a separately trusted feed.

Bundled plugins use the installed UI manifest or the server snapshot from Core.
Their icons can use Phosphor names such as `ph:sparkle`. The UI build embeds
referenced images from the plugin directory or shared `apps/web/app/assets`
so the bundled gallery works offline.
