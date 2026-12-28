# Plugin catalogs in inf.codes

The server ships with the [official catalog](marketplace.json). The source code
for built-in plugins lives in [plugins/](../plugins). Each entry specifies
`source: "builtin:<id>"`, the version, the `required` flag, methods, allowed
calls, a UI slot when applicable, and descriptions in English and Russian.

Built-in plugins start enabled except for two developer tools. You can disable
plugins marked `required: false`, including the chat sidebar (`chat-list`),
agent memory (`memory`) and [concurrency limits](../plugins/concurrency-limit)
(`concurrency-limit`). Chats and memory records stay on their original
computers. Disabling [secret requests](../plugins/secrets) (`secrets`) closes
pending forms and leaves existing files intact.

[Computer Use](../plugins/computer-use) starts with no driver, targets or
grants. A built-in settings page can install the pinned driver on the selected
node, prepare the optional Inf extension and authorize tools for one chat.
Disabling the plugin revokes the connection. Installation, grants and
approvals are unavailable through the CLI and third-party plugin API.

Under **Plugin development**, you can enable each tool independently.

- **Slot catalog** lists places where a plugin can render its UI. Select
  **For plugins** to see slots available to external packages. Use the copy
  icon next to a slot name and paste it into the `slot` field of your manifest.
  Nested slots appear when the plugins that provide them render.
- **Slot highlights** outlines available slots in teal and internal slots in
  purple. The frame icon on the toolbar toggles labels in the current window.

The internal `chats.settings` slot hosts deletion confirmation from `chat-list`
and opt-in automatic titles from `chat-title-generation`. Each control appears
only while its plugin is enabled. Title settings and model discovery belong
to the chat's computer. The `models` and `update` methods are unavailable to
external plugins. See the [text worker contract](../README.md) for the
separate built-in provider path.

The internal `chat-list.footer` slot accepts actions from enabled built-ins
only. Set `slot` to `chat-list.footer` or add a component under that key in
`contributions`. The chat sidebar renders one icon button per contribution
using the plugin catalog icon and localized title. A plugin can supply a
shorter button label and tooltip with the `short` key in both locale files.
The component supplies only the popover body and mounts when the button is
activated. See [Provider limits](../plugins/provider-limits/index.tsx).

To try the CLI with a test device group, run these commands from the repository root.

```sh
bun run cli plugins search chats
bun run cli plugins info chat-list@inf.codes
bun run cli plugins disable chat-list
bun run cli plugins enable chat-list
```

The `plugins` commands require a running local node. The CLI uses `desktop`
by default. To select a different node, run `bun run cli --node mac plugins list`.
You can manage sources with `marketplace` even when the node is offline.

## Submit a community plugin

Keep the source, compiled package and screenshots in your own public GitHub
repository. The [community index](community.json) contains listings only.
After a maintainer merges your listing, people can find it in **Plugins →
Catalog** on a computer. A catalog refresh picks up new listings without an
app update. Choose an existing category from the filter when it fits. The
English and Russian category names map to the same group for all authors.
The author's GitHub login opens the repository. **Source code** opens the
pinned commit when available and the repository otherwise.

### Package a release

Start with the [SDK example](../examples/chat-count). Use API 1, an unused
plugin ID and a stable version such as `1.0.0`. From an inf.codes checkout
with the [pinned Bun version](../package.json) and dependencies installed,
build your own folder. In this example the two repositories are siblings.

```sh
bun plugin-marketplace/submit.ts pack ../my-plugin > ../my-plugin/plugin.json
```

Commit the bundle, its source, build instructions and optional screenshots in
your repository. Push the commit. Copy the direct raw URL for `plugin.json`
using the full 40-character lowercase commit ID in place of a branch or tag.

### Send a link or open a pull request

- **[Open a plugin issue](https://github.com/inf-codes/inf/issues/new?template=plugin.yml).**
  Paste the package URL. Describe what it does, how to test it and why it
  needs each permission. Include screenshot paths and captions if available.
  A maintainer can prepare the listing from your issue.
- **Open a PR.** Generate a listing with the command below. Edit its description,
  category, tags and optional screenshots. Add the object to `plugins` in
  [community.json](community.json). Change only that file. Include testing
  instructions and a link to the source in the PR description.

```sh
bun plugin-marketplace/submit.ts inspect "https://raw.githubusercontent.com/OWNER/REPO/COMMIT/plugin.json"
bun plugin-marketplace/submit.ts check "$(git rev-parse origin/main)"
```

`inspect` reads the exact published bytes, computes SHA-256 and copies the ID,
title and version from the manifest. `check` compares the index to the given
base commit. Without a base, it checks all packages and images.

### Add screenshots

Set the optional `screenshots` field to an array of up to six images. Paths
start at the root of the author's repository, at the same commit as the
bundle. Use a short description of what each image shows. For example, the
following array pairs desktop and phone views.

```json
[
  {
    "path": "screenshots/desktop.webp",
    "alt": "Test results in the project terminal"
  },
  { "path": "screenshots/phone.png", "alt": "The same test results on a phone" }
]
```

Use PNG, JPEG or WebP, up to 2 MiB per file and 4096 pixels per side. Use
lowercase extensions and at most 240 UTF-8 bytes per description. Use sample
data. Keep paths relative and use letters, digits, underscores, hyphens and
dots. Each segment must start with a letter, digit, underscore or hyphen.
Avoid credentials, private paths, pairing codes and real conversations.

### Review and update

Maintainers check the listing, repository links and screenshots before
merging. Quick checks read changed packages and images as data. They never
run a submitted plugin. An issue alone never publishes anything.

**We don't audit third-party code.** A SHA-256 match only confirms that the
downloaded package matches the listing. It cannot establish that the package
was built from the published source or that it is safe. Only install plugins
from developers you trust.

Keep the same ID and repository for updates. Increase the version whenever
the package changes. Submit the new commit and SHA-256 through the same review
process. Updating the index never updates an installation automatically.
Removing a listing leaves previously approved installations intact.

Desktop users can review permissions before installing or updating a package.
The CLI supports the same index. Replace `my-plugin` with the published ID.

```sh
bun run cli marketplace add community
bun run cli marketplace refresh inf-community
bun run cli plugins search my-plugin
bun run cli plugins install my-plugin@inf-community
```

The last command stops after showing the pinned URL, hash and permissions.
If you trust that package, repeat the command with `--yes`. The approved
version syncs to your device group. Server methods run on the computer.
Optional UI code runs in a sandboxed frame on clients that display it.

## Composer Predictions

[Composer Predictions](../plugins/composer-predictions) contributes to
`chat-composer.actions`. Its settings start with generation disabled on
each computer. The composer exposes an empty input through a React context
and keeps control of editing, selection and submission. Only the visible
chat can register interest. The client sends the owner a chat ID, turn ID,
settings scope and revision, and a unique request ID. The owner constructs
the input from stored messages. Clients cannot supply a prompt or tools.

Use the existing CLI with the chat's owning node. `show` reads the cached
result. To dismiss or regenerate, pass the exact `generation` from that
result. A stale generation is rejected. Regeneration can incur a charge.

```sh
bun run cli --node desktop composer-predictions show '{"id":"chat-id"}'
bun run cli --node desktop composer-predictions dismiss '{"id":"chat-id","generation":"generation-from-show"}'
bun run cli --node desktop composer-predictions regenerate '{"id":"chat-id","generation":"generation-from-show"}'
```

The `ensure` and `cancel` operations track each interested editor independently.
The host reserves a private cache entry before contacting the text worker.
Reopening a chat does not replay an interrupted request. A snapshot carries
the configuration, a change counter and an opaque generation ID. Clients
read results for their open chat only. The handler checks installation,
connection, settings and chat state. Sandboxed plugins cannot call these
methods.

The [optional skill](../plugins/composer-predictions/skills/composer-predictions/SKILL.md)
requires the repository CLI. To make it available to a compatible agent,
install its folder in that agent's [skill search path](../README.md#choose-project-files-and-agent-skills).
Inf never installs the skill automatically or supplies it to the prediction
model.

## Create a local catalog

Create a directory called `my-store` next to the repository and add the three
files below. This example exposes a server method called `machine-info.current`
that calls `node.ping` through the SDK. A server plugin can run without a UI.

In `my-store/marketplace.json`, describe the package and point to its subdirectory.

```json
{
  "name": "team",
  "plugins": [
    {
      "id": "machine-info",
      "title": "Machine info",
      "description": "Returns the node name, platform and architecture.",
      "version": "1.0.0",
      "category": "Devices",
      "tags": ["node", "system"],
      "source": "path:machine-info"
    }
  ]
}
```

In `my-store/machine-info/inf.codes.plugin.json`, declare the methods and permissions.

```json
{
  "api": 1,
  "id": "machine-info",
  "title": "Machine info",
  "version": "1.0.0",
  "server": "./server.ts",
  "methods": ["current"],
  "calls": ["node.ping"]
}
```

In `my-store/machine-info/server.ts`, use a default export for the server methods.

```ts
export default {
  current(api: { call(plugin: string, method: string): unknown }) {
    return api.call("node", "ping");
  },
};
```

Register the catalog and check that the CLI can find the new entry.

```sh
bun run cli marketplace add path:../my-store
bun run cli marketplace list
bun run cli plugins info machine-info@team
bun run cli plugins install machine-info@team
```

The last command shows the source, version, methods, permissions and UI slot.
On the first install, it exits with an error before building local code unless
you pass `--yes`. Review the code and permissions. If you trust the package
on every device in the group, install it and call the method.

```sh
bun run cli plugins install machine-info@team --yes
bun run cli machine-info current
```

The CLI builds the package and sends it to the local server via `plugins.import`.
Then `plugins.install` enables it across the group. You cannot import a package
with `--target`. Other devices receive the relative path `path:machine-info`.

## Publish a catalog over HTTPS

An HTTPS catalog needs a prebuilt JSON package with the fields
`{ manifest, app, server }`. Build the same example and compute the SHA-256
digest of the exact bytes you will publish.

```sh
bun -e '
  import { buildPackage } from "./apps/cli/src/build.ts";
  const bundle = await buildPackage("../my-store/machine-info");
  const body = JSON.stringify(bundle);
  await Bun.write("../my-store/machine-info.json", body);
  console.log(new Bun.CryptoHasher("sha256").update(body).digest("hex"));
'
```

Give the new catalog a distinct name. In the plugin entry, set `source` to
the full package URL, such as `https://store.example.org/machine-info.json`.
Set `sha256` to the 64 lowercase hexadecimal characters printed above.
Upload the catalog and package, then register the catalog with
`bun run cli marketplace add https://store.example.org/marketplace.json`.

Preserve every byte of the published JSON, including spaces and line breaks.
The CLI checks the digest before parsing the package. Use direct HTTPS URLs
for both files. Credentials, query strings, fragments and redirects are not allowed.

## What syncs across devices

- Adding or refreshing a source fetches only metadata. The CLI stores the
  source list locally in `$INF_CODES_HOME/marketplaces.sqlite3`. The default
  data directory is `~/.inf.codes`. CLI search includes external listings
  before you approve them.
- After import, the listing and installation state sync across the group.
  You can manage approved packages on a computer or phone. Run
  `plugins install <id>` to enable the approved version. To upgrade, review
  the new version and run `plugins install <id>@<catalog-name> --yes`.
- `marketplace refresh [name]` reloads enabled sources. If a refresh fails,
  the CLI keeps the last working catalog. `marketplace disable <name>` pauses
  updates and hides listings from search. `marketplace enable <name>` reloads
  the source before enabling it. `marketplace remove <name>` forgets the source.
  Installed packages keep working. The official catalog ships with the server.
- If several catalogs offer the same unused ID, specify `id@catalog-name`.
  Once an ID is in use, the server checks both the catalog name and `source`.
  The community catalog records the author's repository URL as the stable
  source so it can pin each version to a different commit.

## Limits

Catalog names must match `^[a-z][a-z0-9._-]{0,63}$`. The names `inf.codes` and
`inf-community` are reserved. Plugin IDs and method names must match `^[a-z][a-z0-9-]{0,63}$`.
Each ID must be unique within its catalog. The `id`, `title` and `version`
fields must match the package manifest. The supported API version is 1.

| Field                      | UTF-8 limit            |
| -------------------------- | ---------------------- |
| Catalog and local manifest | 1 MiB each             |
| Built package              | 512 KiB                |
| `title`, `category`        | 120 bytes each         |
| `version`                  | 48 bytes               |
| `description`              | 1,024 bytes            |
| Listing `source`           | 512 bytes              |
| `tags`                     | 24 tags, 64 bytes each |

Only local catalogs can use a `path:` source. The package must be in a
subdirectory of the catalog. For UI code and calls between plugins, see the
[React and server example](../examples/chat-count) and the [SDK types](../packages/app/plugin-sdk/src).
Run `bun test plugin-marketplace apps/cli` to test the catalog and CLI.

## Use one plugin inside another

To send a [notification](../plugins/push-notifications), add
`push-notifications.send` to `calls` and invoke
`api.call("push-notifications", "send", { title, body, chatId })`.
Only `title` is required. If you pass `chatId`, use the chat ID on the node
handling the call. Notifications can appear on a locked phone. Keep secrets
out of them. External plugins cannot call other notification methods.

The built-in chat provides the `chats.widgets` slot above the message field.
[Ask User Question](../plugins/ask-user-question) uses it for the answer form.
You can disable `ask-user-question` in the catalog.

[Automations](../plugins/automations) uses `activityBar` for navigation and
`workbench.tools` for quick creation. An enabled built-in can own the route
`/<id>` through `page.<id>` and `title.<id>`. The workbench keeps a visited
page's state across navigation and unmounts it when the plugin is disabled.
Sandboxed packages cannot claim these pages or call `automations.*`.
The built-in `propose_automation` tool and the
[text fallback](../plugins/automations/instructions.md) only prepare drafts.
Saving requires explicit confirmation in Inf.

The required `settings` plugin handles the
[inf-theme reply format](../plugins/settings/instructions.md). Only explicit
user actions on cards and the create-only Codex tool can save an agent's
suggestion. Rendering Markdown never runs a mutation. External plugins cannot
call `settings.theme`. Their frames inherit the active color tokens without
receiving theme names or access to the shared library.

The trusted editor sends `settings.theme` to an online node in the group.
Create takes the group scope and a named palette. Edit and delete also
require the exact ID, revision and writer from that entry. Servers merge
entries independently, ordering edits by revision and then writer ID. A
deletion marker always wins for that ID, including after offline edits.
Only the selected ID and scope are stored in the client's local preference.
Phones receive the current snapshot directly from each connected computer,
including on first pairing. A server keeps the replicated records when
their original writer goes offline. Changing from a standalone installation
to a different device group opens a separate database.

The [chat count example](../examples/chat-count/app.tsx) uses the same slot
and exposes a nested slot with `<Slot name="details" />`. The component receives
`Slot` through `defineApp`. The [manifest for the second plugin](../examples/chat-sources/inf.codes.plugin.json)
targets the nested slot with `"slot": "chat-count.details"`.

To try the example without publishing it, open
**Plugins → Catalog → Install from folder** on a computer. Select `examples/chat-count` and
`examples/chat-sources` one at a time and confirm each installation.
To install them from the CLI, run these commands from the repository root.

```sh
bun run cli plugins add examples/chat-count
bun run cli plugins add examples/chat-sources
bun run cli plugins install chat-count
bun run cli plugins install chat-sources
```

You can install the plugins in either order. Both appear in the active chat.
Disable `chat-sources` to hide just the nested row. Disabling `chat-count`
hides the slot and the row together.

To add a settings page, include both localized titles in the manifest.

```json
{
  "settings": [{ "id": "display", "title": { "ru": "Вид", "en": "Display" } }]
}
```

When the page opens, the component can check `page === "display"`.
`saveSettings` replaces the plugin settings on this device with a JSON object
of up to 16 KiB. All open views of the plugin on the device receive the new values.
