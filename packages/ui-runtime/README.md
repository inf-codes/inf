# Desktop UI runtime

Run `bun packages/ui-runtime/build.ts` from the repository root to generate the Tauri assets in `packages/ui-runtime/dist`. The build emits a shared React host and separate JavaScript and CSS files for each view. Run `bun test packages/ui-runtime/tests` to check the registry, replacement root, cross-plugin slots and client refresh behavior.

## Edit a bundled plugin

Run `bun run dev` from the repository root and select the local computer. Save a file under `plugins/<folder>/` to update an existing bundled plugin. No version bump or signing key is needed. The terminal prints build errors and the next save retries automatically.

CSS edits keep the components mounted. Changes to the view or its translations remount that plugin's components, which can reset their local state. Server edits wait for active calls, jobs and turns to finish. The desktop keeps the changes in memory and leaves installed packages alone. If you enabled an official feed for testing, set `INF_OFFICIAL_CATALOG=off` to resume local server updates.

Restart the command after changing plugin IDs, the distribution policy, migrations, native capabilities or shared runtime code. Use the [signed update flow](#try-a-local-update) to test release delivery. Plugins installed from a folder keep their separate installation and approval flow.

## Trust boundary

`distribution.json` selects the bundled package directories and names the required owner of `app.root/v1`. Every selected package supplies a `plugin.json` with a matching ID, a view entry and a stylesheet. Importing React or `@inf.codes/ui-runtime` in a view uses the host's shared modules. A trusted publisher can deliver a signed view or a [combined server and UI package](../plugin-sdk/README.md#release-a-server-and-ui-together) through the connected node.

Optional bundled UI-only plugins can set `"defaultEnabled": false` in `plugin.json` to start disabled. Core uses this default only until the user chooses a setting for that computer. The client also respects it while waiting for the computer's catalog. See [Agent Graph](../../plugins/agent-graph/plugin.json).

These trusted views share the desktop WebView and access the whole local snapshot. Their permission lists document intended API usage. They do not sandbox JavaScript. Keep third-party code and remote URLs out of this distribution.

A built-in view can import a settings page exported from a workspace plugin. Include that component's utility classes with an explicit `@source "../computer-use/settings.tsx";` in the view stylesheet. The build restricts shared sources to individual TSX files in sibling packages. External views stay isolated.

## Local program setup

Trusted desktop views can register a page with `localOnly: true` and use `nativeBinaries(useCore().local)`. Declare the methods the view calls in `permissions`. These owner operations are unavailable to isolated views, server callbacks and peers. For hosts predating this API, check `typeof nativeBinaries === "function"` before registering a new page in an updated view.

| View action                    | Local method       | Result                                                                                                                                                                                                                           |
| ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.list(plugin)`             | `binaries.list`    | `BinaryBinding[]` for one plugin, including paths, operation policy, binding revision and optional package information. Filtered reads verify files for installable bindings.                                                    |
| `api.install(row)`             | `binaries.install` | `BindingReceipt` for the exact archive SHA-256 and revision shown to the user. The host chooses the target, download URL and destination from the [installed manifest](../plugin-sdk/README.md#offer-a-verified-native-package). |
| `api.pick()`                   | `binaries.pick`    | Absolute local path or `null` on cancellation. Picking a file grants no access.                                                                                                                                                  |
| `api.bind(row, path)`          | `binaries.bind`    | `BindingReceipt` for the selected executable after review. The binding includes all declared operations.                                                                                                                         |
| `api.unbind(row)`              | `binaries.unbind`  | `null`. Removes the binding and retains the private package.                                                                                                                                                                     |
| `openPrivacyPane(local, pane)` | `privacy.open`     | Opens macOS System Settings for `accessibility` or `screenRecording`. The user chooses whether to grant access.                                                                                                                  |

Display the source host, version and size before offering a download. Only install a supported target after a user action. A cached file is a hint until the host verifies it again. Each write includes the row's `expectedRevision`. Reload after a write or a `revision_conflict` and wait for the user to confirm changes. Avoid checking a program on every chat event. See [the Computer Use page](../../plugins/computer-use/settings.tsx).

## Publish official plugins

Release builds of desktop and headless Core check [`plugins-marketplace/official/index.json`](../../plugins-marketplace/official/index.json) on the `main` branch of `inf-codes/inf` at startup and once a minute while clients poll. **Plugins → Check for updates** also asks the selected computer to check. Only the computer fetches the complete distribution. It verifies the P-256 index, the size and SHA-256 of the referenced file, each signed UI and its matching server digest, and the plugin manifests before staging. The community directory and community publishing keys cannot authorize this channel.

Inf 1.3.0 already understands this signed feed. It first checks at startup, on demand or on its original six-hour schedule. Once the new Marketplace launcher arrives, it requests a check every minute while visible and on focus, reconnection or opening Plugins. The old Core still uses the original URL, so GitHub's cache may delay delivery for a few minutes. Newer Core builds rotate the cache key for the small index each minute. These checks are independent of application releases.

Core checks new server modules before activation. Compatible plugins activate without restarting Inf. A running call, job, transfer or pending turn can delay one plugin while others update. Its previous server and paired interface stay selected together until it is idle. Core retries from the signed cache even when offline. In `market.list` and `state.snapshot`, `official.active` identifies the accepted distribution, `waiting` lists deferred plugin IDs and `blocked` lists releases that need a newer Core.

Each profile keeps the current and previous signed packages in `official.sqlite` and retains older packages needed for compatibility. Core checks signatures again on startup. A missing or damaged download leaves the previous compatible version available. The app includes an offline seed for first use. Matching UI versions reuse the local code. Paired clients fetch missing interfaces and newer versions through `views.get` and verify their signatures locally. Server code runs on the computer.

Set optional top-level fields in `plugin.json` when a release uses a newer host feature. For example, `"minAppVersion": "1.5.0"` requires Inf 1.5.0 on the device displaying the interface. Set `"minCoreVersion": "1.4.0"` to require Core 1.4.0 on the selected computer. For server-only plugins, `minAppVersion` supplies the default Core minimum. Use plain major.minor.patch versions. Bump the plugin version when changing requirements.

An incompatible release stays visible in Plugins with the current and required versions. The card links to update settings for this device or directs the user to the selected computer. Core withholds incompatible interface code and keeps a compatible server release when available. An older interface-only plugin can remain active. A paired interface must match its server. Both Core and the client need the app release that introduces these checks.

### Automatic publication

A push to `main` runs [Official plugins](../../.github/workflows/official-plugins.yml). The build uses a disposable key. It compares signed payloads, server code, compatibility requirements and the required plugin set against the current feed. Unchanged builds stop here, even when signatures differ. A higher source version wins. Otherwise changed plugins receive the next patch version, including changes to translations, CSS or shared imports. The build recompiles both halves of a combined package with the same version. It leaves source manifests unchanged.

A separate job on a fresh runner verifies the artifact and uses `INF_PLUGIN_PUBLISHER_PEM` from the `official-plugins` GitHub environment, restricted to the `main` branch. Only the signing step receives this secret. Keep the matching public key in `publisher.pub`. The final step uses the repository token to open a PR with just the signed index and its content-addressed file. It checks the source commit, changed paths, bot identity and exact PR head before merging. It never submits a review. Pull the resulting merge before pushing again. Branch protection remains in effect.

### Compatibility and manual checks

1. Add an `inf.<folder>` plugin under `plugins/` and list its repository in `plugins-marketplace/marketplace.json`. Add views to `distribution.json`. Include mandatory views in `required`. A server is required unless its manifest or provider declares `optional: true`. A combined plugin is required if either half is required. Existing host requirements remain in force.
2. Increment the plugin version for an explicit release or let the workflow advance its patch version. Keep supported host APIs, slot sets, plugin types and existing migrations stable. New TS plugins can use APIs already present in the installed host. Native binaries, new Rust APIs and changes to host-pinned CLI discovery require an app release. A new provider version can require fresh local approval.
3. Run `bun run test:official` to exercise a temporary publisher, an isolated Core build and an offline profile. For a local feed use an absolute directory as `INF_OFFICIAL_CATALOG` and check manually. Debug builds default to off. Set the value to `github` to check the public channel or `off` to use only the seed and local catalogs.
4. With the production signing key in the local publisher directory, choose a strictly increasing positive revision and a dedicated output directory. Only the publisher needs the private key.

```sh
bun run plugins:pack "$REVISION" .inf.codes.local/official
bun run plugins:publish .inf.codes.local/official --check
```

The check uses GitHub CLI to compare the signed index with the published index on `main`. After reviewing the distribution, run `bun run plugins:publish .inf.codes.local/official --publish` to publish the two JSON files together. The publisher adds one commit to `main` under `plugins-marketplace/official/`. It requires permission to push there and stops if the branch advances during publication. Pull the commit before making further changes. For a pull request, commit the two signed files in that directory instead. App builds never publish plugin updates.

## Isolated pages and slots

Start from [Quick notes](../../examples/notes/ui.tsx). Install the folder through the [desktop picker](../plugin-sdk/README.md#install-from-a-local-folder). Each enabled plugin runs in a dedicated opaque-origin worker. The client checks the selected package digest and registers its contributions in the same page history and slot registry as the bundled views. A digest identifies the installed bytes. It provides no publisher identity.

- Use `defineView`, `ui.pages.register`, `ui.navigation.add` and `ui.slots.add`. Declare every host area and slot in `requires.slots` and set `requires.uiApi` to `^1.0.0`. Use the full ID returned by `register` with `useArea`. Only your own pages, items and routes are visible. Opening a host area from outside your pages requires recent user interaction. Page parameters are flat string or finite number records. `localOnly`, `keepMounted`, `validate` and the `active` page prop work across the bridge.
- Use `workbench.tools/v1` for a launcher, `workbench.pages/v1` for a full page, `workbench.sidebar.pages/v1` for sidebar navigation and `settings.pages/v1` for preferences. A single tool button uses the host's rail style and the bundled `ph:` glyph named by `plugin.json`. A header action in `workbench.header.trailing/v1` can call `rightPanel.show(yourId)` to display your `workbench.right/v1` contribution. Inf provides the compact sheet.
- For nested navigation, define an area under your ID, such as `example.notes.inside/v1`, with `ui.navigation.defineArea`. Use `PageOutlet` or `Slot` to render your own contributions. The root and internal navigation slots are reserved.
- Import React and hooks from `react`, the APIs above, `useI18n`, `translator` and `useCore` from `@inf.codes/ui-runtime`, and optionally `Button` from `@inf.codes/ui/components/button`. Use ordinary JSX with text, layout elements, buttons, inputs, selects, textareas and tables. Write plain CSS in `entries.style`. The client supplies theme variables and renders a validated tree in an opaque-origin document whose only script is the built-in renderer. Arbitrary HTML, URL attributes, portals into the host and DOM refs are unavailable. Events arrive asynchronously with key modifiers and the control's value and checked state. They cannot synchronously cancel browser defaults.
- `useCore().state` and slot props expose only projected fields for approved `identity.read`, `projects.read`, `workspaces.read`, `chats.read`, `turns.read` and `messages.read` grants. Collections without grants are empty. Attachments, provider activities and drafts stay private. `composer.insertText` allows a user action to request insertion in a supporting slot. A queued request can still be rejected if the selection changes. The worker has no direct client, storage, network or native bridge. `useCore().plugin` calls only the matching server and approved methods.

## Try a local update

1. For a custom publisher, set `export INF_VIEW_KEY_DIR="$PWD/.inf.codes.local/test-publisher"` and run `bun run views:keygen` once from the repository root. Keep the variable set when building Core and the frontend. Otherwise builds pin the repository's `packages/ui-runtime/publisher.pub`. Keep the private key outside any distributed artifacts.
2. Set `export INF_VIEW_CATALOG="$PWD/.inf.codes.local/catalog"` in the shell that starts Tauri and packs the release. By default Tauri scans the profile's `catalog/` and the packer writes under the publisher directory. Use an absolute path for both.
3. Build and launch the initial desktop client with `bun run dev`. Keep it running. Copy `plugins/chat-list/` to `.inf.codes.local/chat-list/` to preserve its relative imports outside the watched directory. Change the view or CSS in the copy and raise its manifest version above the bundled version.
4. In a second shell with the same environment, run `bun run views:pack inf.chat-list .inf.codes.local/chat-list`. The packer only builds that view. It signs the manifest, JavaScript and CSS together.
5. In **Plugins**, check the declared permissions and click **Update**. The client verifies the signature, version, API, view identity and slot set. **Roll back** restores the previous compatible implementation. A reload revalidates the saved release on that node.

The local publisher uses P-256 through Node crypto in Bun and Web Crypto in the client. A build without a pinned public key cannot load publisher updates. This mechanism assumes a trusted author. Replacing the list preserves the mounted conversation, which owns the draft. Replacing the composer or the whole workbench can still discard local component state.

Run `bun run test:views` with Chrome installed to exercise a signed replacement and a tampered package against the headless Core. The test supplies its own publisher, profile and local Git repository.

## Updating clients that are already installed

Publish a new version for each JavaScript or CSS change. A connected client follows the active version on the selected computer. For a bundled view the host needs the matching signed package in its catalog. Installing a release or rolling it back also changes the active version. A newer offer in the marketplace still requires an explicit update.

For a local desktop with plugin reload enabled, bump the version in the plugin manifest and run `bun run views:publish` from the repository root. Pass individual IDs to sign a subset, for example `bun run views:publish inf.git`. This writes signed packages to `apps/desktop/dist/catalog/` by default. The running desktop reads that directory directly. Only the publisher needs the private key. The selected computer and the paired client must pin the corresponding public key. Ordinary builds and file saves never sign code.

With the official feed off, `state.snapshot` and `market.list` report `official.localOnly: true` so clients including Inf 1.3.0 send their app version for compatibility checks. **Plugins → Update** asks the selected computer to refresh its catalog, then retries the active interfaces. The phone can also pick them up on reconnect. An unsigned edit stays on the computer.

Core emits `view.changed` when the bundled policy changes across restarts or a matching signed package appears or disappears. While clients poll for events, Core checks catalog file metadata at most once every two seconds across all clients. The UI refreshes on reconnect and foregrounding and retries failed transfers. Older hosts are covered by a periodic check while the remote client is visible. The client verifies the package before swapping the view and its stylesheet in the open application.

Keep the plugin type and contributed slots stable across signed updates. Older clients compare both before replacing a view. A removed action can leave its slot registered with a component that returns `null`.

When retiring an entire optional view, remove it from `views` and add its ID to `retired` in `distribution.json`. Core reports that ID as disabled so a paired client stops rendering its bundled copy. An absent catalog entry alone leaves the local copy active.

## Translate a plugin

Add a `locales` directory next to `plugin.json`. Both isolated and signed views can read their own messages with `useI18n`. The plugin compiler includes the dictionaries in the UI bundle. Each enabled plugin contributes its languages to **Settings → General → Interface language**. Rebuild and update the plugin when you add a file. Switching between installed languages updates open views immediately.

For example, put `{"save":"Save","navigation.notes":"Quick notes"}` in `locales/en.json` and `{"save":"Salvar","navigation.notes":"Notas rápidas"}` in `locales/pt-BR.json`. The second key labels the navigation item whose local ID is `notes`. Keep the ID unchanged. Call the hook in a component.

```tsx
import { useI18n } from "@inf.codes/ui-runtime";

export function SaveButton({ save }: { save: () => void }) {
  const { t } = useI18n();
  return <button onClick={save}>{t("save")}</button>;
}
```

- Use a BCP 47 language tag, such as `ja`, `pt-BR` or `zh-Hant`. Each key falls back independently from region to script, language, English, then the supplied default or the key itself. A partial regional file is enough.
- `useI18n("actions")` looks up `actions.save` for `t("save")`. You can store it in `locales/actions.fr.json` as `{"save":"Enregistrer"}` or nest it in `locales/fr.json`. Define a key only once per language.
- Pass variables with `t("greeting", { name })` for a message such as `Hello, {name}`. A numeric `count` selects plural keys such as `files.one` and `files.other`. Use the hook's `locale` for date and number formatting. Keep user data out of translation keys.
- From the repository root, `bun run i18n:sync fr examples/notes` adds missing keys as `null` without replacing existing translations. Fill them in, then run `bun run i18n:sync fr examples/notes --check`. Omit the folder to target all bundled views. Empty templates stay out of the language menu.
- The workbench owns the shared chat controls. Use `agents.loadingStates.thinking` in `plugins/workbench/locales/fr.json` or nest `loadingStates.thinking` in `plugins/workbench/locales/agents.fr.json`. These translations also reach controls rendered inside other views.

Third-party signed views using this API require `minAppVersion` of at least `1.3.1`. Official views targeting 1.3.0 carry a compatibility module for that host. New hosts use their built-in language context. The folder importer uses a closed manifest format. Omit that field for isolated installations.

The [Quick notes example](../../examples/notes/locales) uses shared Portuguese and a small Brazilian override. The hook returns `{ locale, t }`. `translator(catalog, locale, namespace?, defaults?)` provides the equivalent for pure helpers and tests. The `ui` dictionaries in bundled plugins use English phrases as keys. Message values are plain text. Supply dynamic values separately. The optional `defaultValue` in the variables object supplies a final fallback. Both `{name}` and `{{name}}` work.

The compiler checks every JSON file with the same confined reader as a folder install. Only the locale and the plugin's own menu items cross the worker boundary. No translation fetch or extra permission is needed. Slot identity, navigation routes and stored preferences stay independent of translated labels. The app setting is separate from the language used for speech recognition.

## Shared preferences

The selected computer stores preferences in its Core profile. The required `inf.preferences` plugin shares the interface language, active theme, syntax colors, chat deletion confirmation, chat grouping and sort order, shortcut order and visibility, chat list and right panel widths, voice input mode, speech model and language, and the automatic download switch on supported platforms. Each screen fits both panels to its available space. Microphone access and app installation remain local actions.

Workbench imports existing choices on the first connection only for settings the computer hasn't set. Each computer has its own cache and queue of offline edits. A save sends just the changed fields with the last read revision. On a conflict, Workbench reads again and reapplies pending edits. Independent edits merge. For the same field, the last accepted write wins. A host without `inf.preferences` uses local settings.

Built-in views report explicit edits with `preferenceEdited(key, value)` from `@inf.codes/ui/lib/preferences` and use `onPreference` to apply incoming values without writing back. Register new interface keys in the [shared contract](../../plugins/preferences/contract.ts) with a validator and a Workbench default. Keep private data, CLI paths, credentials and chat drafts out of this store. Server plugins retain their own settings and revision checks.

An open **Voice input** page also watches `voice.models` on the selected computer. A transfer started by a different client appears even if the microphone is off. Only the device where you pressed **Download** submits the download request.

## Notifications in trusted views

The shell mounts one notification viewport. Import `toast` from `@inf.codes/ui/components/toast` and call `toast.add({ title, type: "error", priority: "high", timeout: 5000 })` with a localized message. Keep the returned ID to dismiss an obsolete message with `toast.close(id)` when the user retries. Signed views that also support earlier shells should check for the shared manager before using it.

## Local speech recognition

The `composer.voice/v1` slot can share the draft and attachment picker while recording. When `inline` is available, call `voiceBusy(true, true)`, portal the controls into `inline.target`, render `inline.content` before the provisional transcript, and include `inline.attachment` in the toolbar. The composer keeps its picker and preview tray mounted. If the picker hides the document, pause capture until it returns. On a normal page hide, cancel capture.

Call `insert(text)` only with the final transcript. The composer appends it to the latest draft including any files selected while transcribing. Release the controls with `voiceBusy(false)` on completion, cancellation or unmount. Older contributions that call `voiceBusy(true)` retain the exclusive recording layout.

Use the existing `voice.models`, `voice.download` and `voice.transcribeLocal` permissions for the matching RPCs. Capturing microphone audio also requires `microphone` and an explicit user gesture. Keep the whole recording on the same selected computer. Model IDs refer to the host's built-in catalog. Callers cannot supply URLs or paths.

1. Read `voice.models({})`. Each entry includes `id`, `status`, optional `languages` for manual selection and optional `preview`. A `stream` model has a streaming decoder. A `window` model reprocesses a bounded phrase. Skip preview for any other value, including older hosts. Start a requested download with `voice.download({ model })` and wait for `ready`.
2. Record immediately. For optional preview, generate a fresh random 128-bit `session` as 32 hexadecimal characters and call `voice.transcribeLocal({ preview: "open", model, language, session })` alongside recording. Omit `language` for automatic selection. Only feed audio after an `{ ok: true }` reply. Keep the session private to the recording and the calling device.
3. Call `voice.transcribeLocal({ preview: "feed", session, sequence, pcm })` in order, starting at sequence zero. Encode 100–4000 ms of mono 16 kHz signed 16-bit little-endian PCM in standard base64. The built-in view sends 320 ms for streams or 800 ms for windows. Each `partial` replaces the entire previous preview. An empty string clears it. Stop preview on failure and never replay uncertain frames.
4. On stop or cancellation, send `voice.transcribeLocal({ preview: "close", session })`. The host allows one active preview, expires it after eight idle seconds and bounds the audio to 122 seconds including padding. The view limits recording to two minutes.
5. On explicit confirmation, send the full original `voice.transcribeLocal({ model, language, mimeType, audio })`. Use base64 WebM, Ogg or MP4 up to 680,000 decoded bytes. When previewing, also pass `previewSession: session` to retire that recording’s preview even if the close reply is delayed. Only its final `text` belongs in the draft. Cancellation discards partials and late replies. Local processing never switches to `voice.transcribe`.

The host build reads `speech-models.json` only from bundled views with `voice.download`. See the [catalog](../../plugins/voice/speech-models.json) for the model IDs, language overrides, decoder settings and asset layout. A GGUF entry references one file. A TZF pack references the recognizer, voice activity detector and language detector in that order. Pin each source to a revision, byte count and SHA-256 digest. For gzip transfers the nested `gzip` record pins the installed bytes as well. Catalog changes require a new host build.

## Custom themes

Open **Settings → Appearance → New theme** to start with the current palette. The editor previews the colors and adjusts contrast for readability. On a phone, swipe through the palette while the save and cancel controls stay in reach.

The selected computer stores **My themes** in its Core profile through the built-in `inf.themes` plugin. Paired clients share additions, edits, removals and the active theme. Removing the active theme selects **Follow system**, which follows each device's own light or dark mode.

Existing local themes join the first computer's library. Each additional computer has a separate cache. Changes made offline sync on reconnect. Concurrent edits to a palette are kept as separate copies. When connected to an older computer without the library plugin, themes remain local.

The optional **Theme suggestions** plugin provides the `propose_theme` tool and its chat widget together. Ask an agent to make a theme for Inf, for example “Design a dark ocean theme with mint highlights.” Each proposal contains a name and hex colors. The computer saves suggestions with the originating chat. **Install theme** adds a copy to **My themes**. **Apply theme** switches connected clients to it. Disabling suggestions leaves saved palettes available in Settings.

## Drafts in saved replies

Older Codex replies can end with a redacted proposal. Chat passes the last line of a completed assistant reply to `chat.widgets/v1` as `preview` with `tag`, `data`, `chatId`, `turnId` and `archived`. The usual composer context has `chat` and `turn` instead. Widgets should render nothing for unknown tags and treat the payload as untrusted input. Opening a chat never replays a tool.

For automation drafts, the source computer checks the schedule and resolves the original agent. Select **Review automation** to edit the instructions. **Confirm and schedule** starts the delay. The source turn identifies the request so another attempt after a disconnect reuses the saved task.

## Contributing to a slot

Open **Settings → Slot Inspector** to search for a slot or the plugins that contribute to it. Press **Cmd/Ctrl + Shift + L** to highlight mounted slots, including empty ones. The [inspector](../../plugins/slot-overlay/README.md) uses `useSlotCatalog()` to observe the registry and `useSlotInspection(active)` to request paired markers without remounting slot content.

`workbench.overlay/v1` receives the current selection even while settings are open. Use it for cross-page controls and notification listeners. `composer.context/v1` sits above the draft and provides `insertText(text)` alongside the selection. Check the return value before showing a success message.

Workbench passes the current `Selection` to `workbench.header.trailing/v1` and `workbench.right/v1`. A header button calls `rightPanel.show(pluginId)` to open its panel or `rightPanel.show()` to close it. The panel checks `rightPanel.active` and uses `rightPanel.compact` to choose between a sheet and a split layout. Render `rightPanel.header?.(closeLabel)` first for shared tabs and controls. Keep a local close button for older hosts. In split mode, render one element that fills the right slot. Workbench provides its width and divider and moves the chat list into a drawer when three columns cannot fit. In compact mode, apply `rightPanel.sheet?.style` to the sheet and render `rightPanel.sheet?.divider` inside it. The [Files view](../../plugins/files-view/ui.tsx) uses both slots and the shared `CodeEditor` control. Hosts must bundle Monaco and its worker before they can run this editor offline.

For a tab under the chat, declare and register `workbench.panel.bottom/v1`. Workbench shows the plugin name and icon, mounts the selected tab, remembers the panel height and hides the panel toggle when there are no contributions. Use `bottomPanel?.show(pluginId)` and `bottomPanel?.show()` to open and close a tab from another slot. Isolated plugins may open or close only their own registered panel after a user gesture. The persistent connection region still uses `workbench.bottom/v1`. On desktop, Cmd/Ctrl + B toggles the chat list, Cmd/Ctrl + Shift + B toggles the right panel and Cmd/Ctrl + J toggles the bottom panel.

Standalone desktop indicators contribute to `workbench.status/v1`. A trusted view with local state can return `selection.statusBar?.start(indicator)` or `selection.statusBar?.end(indicator)` alongside its own content. Provide an inline fallback if the control is required on mobile.

Trusted `chat.widgets/v1` and `composer.context/v1` views can use `renderAction?.(button)` to share a single row above the composer. Keep expanded content in the original slot. For a contextual tab, register `rightPanel.attach?.({ id, name, icon, closeLabel })` in a layout effect, return its disposer and render `rightPanel.render?.(id, content)` alongside the action. The host supplies the tab bar and compact sheet. See [Chat tasks](../../plugins/inf-control/tasks.tsx).

A view exports a setup function. Plugins choose the slots they expose and the props they pass. The runtime only requires the root slot. For example, a trusted view can add a button to every chat row by exporting this from its view entry.

```tsx
import { type Chat, defineView } from "@inf.codes/ui-runtime";

export default defineView((ui) => {
  ui.slots.add("chat-list.row.actions/v1", ({ chat }: { chat: Chat }) => (
    <button
      type="button"
      onClick={() => navigator.clipboard.writeText(chat.id)}
    >
      Copy ID
    </button>
  ));
});
```

The workbench's [selection contract](../../plugins/workbench/slots.ts) is shared by the sidebar, blank workspace, header actions and main region. The chat view supplies `chat.message.actions/v1` and `chat.composer/v1`. The composer supplies `composer.actions/v1`. A rewritten workbench can preserve the contracts and render those views in a new layout.

The `chat.composer/v1` context extends the selection with an optional
`AttachmentPreview` component. Render it with the selected `file`, the current
`chatId` (or draft ID) and a `close` callback. This lets drafts use the same
image tools and text viewer as messages without uploading a file. Keep a
fallback for chat views that only supply the selection.

After a staged message is acknowledged, the composer can call
`rememberPreviews(chatId, turnId, urls)` if present. Pass small PNG, JPEG or
WebP data URLs in file order, with `undefined` for missing previews. Chat View
keeps up to four batches in memory for the sending window. Opening a preview
still fetches the original file from the selected computer.

### Text selection in views

Workbench disables text selection on the surrounding interface. Apply `select-text`
to the message or output users can copy. Use `select-all` for a value that should
be copied as a whole. Keep these classes off scroll containers and toolbars so a
drag from empty space cannot select nearby content. Text fields, editable
regions, code blocks and alerts already support selection.

### Chat text selection

Declare `chat.selection.actions/v1` in your view's `requires.slots`. Chat View mounts
the slot next to its built-in actions while text is selected within one message.
`ChatSelectionActions` includes the selected `text`, its Markdown `quotation`
with skill mentions escaped, and the source `chatId`, `turnId`, `messageId` and
`role`. Treat the text as untrusted. Only act on a user click.

```tsx
import { type ChatSelectionActions, defineView } from "@inf.codes/ui-runtime";

export default defineView((ui) => {
  ui.slots.add<ChatSelectionActions>(
    "chat.selection.actions/v1",
    ({ canCompose, quotation, insertText }) =>
      canCompose ? (
        <button
          type="button"
          onClick={() => insertText(`Explain this passage.\n\n${quotation}`)}
        >
          Explain
        </button>
      ) : null,
  );
});
```

`insertText` appends to the originating chat's draft, focuses the composer and
closes the bar on success. It never sends a message. It returns `false` for a
stale selection or a rejected edit. Hide draft actions when `canCompose` is
false. Use `dismiss()` to close the bar after other actions.

## Metadata reads

A client shares an in-memory `useCore().metadata` cache across its mounted views. Use `metadata.key(identity, plugin, method)` for a parameterless metadata read with the same response shape in each view. Pass the plugin version and its binary binding revision. A different node, network, release or binary binding gets a fresh entry.

Use `metadata.peek(key)` for synchronous rendering and `metadata.load(key, fetch, refresh)` for a coalesced read. The default freshness window is 30 seconds. A manual refresh skips it and keeps the previous result visible for up to ten minutes, even if a refresh fails. The cache keeps up to 32 settled entries. It never writes to disk. Commands, credentials and chat content do not belong in this cache.

## Transport

`Client` accepts a transport function. Desktop binds it to the Tauri `call` command. Subscribers observe one ordered snapshot. The client polls `events.list` after the snapshot cursor, fetches a fresh snapshot after changes and retries reads after disconnection. It never automatically repeats a command. An unchanged draft reuses its operation ID if the user retries a failed send in the current session.
