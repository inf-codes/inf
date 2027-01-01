# Quick notes

Open **This computer → Plugins → Install from folder** in Inf. Select this directory, review the permissions and choose **Install isolated**. Building from source needs Bun. You can also [prepare a folder for computers without Bun](../../packages/plugin-sdk/README.md#install-from-a-local-folder).

Select the pencil in the tool rail and save a note. Open **Settings → Quick notes** to return to the same page. A paired phone connected to this computer can read and add notes. Switch computers to change the available plugins and data.

- [plugin.json](plugin.json) declares the pages, slot, two RPC grants and private storage.
- [ui.tsx](ui.tsx) registers a launcher, a workbench page and a settings page. [style.css](style.css) uses the current theme.
- [locales](locales) contains the plugin's translations. `pt-BR.json` overrides just the phrases that differ in Brazilian Portuguese. Other keys come from `pt.json`, then `en.json`. To add a language, place its JSON file here and rebuild the plugin. Inf adds the language to **Settings → General** when the plugin is active.
- [server.ts](server.ts) validates the text and runs parameterized queries against the plugin's [SQLite table](migrations.ts).

To make your own plugin, copy this folder, replace `example.notes` in the manifest, RPC grants and UI, and edit the name and code. Use a new version for each update. The ID determines which private database the plugin opens. The optional `tsconfig.json` resolves editor types in this repository. Installation only needs the manifest and source files.
