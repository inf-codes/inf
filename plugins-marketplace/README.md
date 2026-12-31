# Plugin directory

[marketplace.json](marketplace.json) lists plugin IDs and public GitHub repositories.
The marketplace reads this list when the app is built. Opening a listing lets
you inspect the source. Listing a repository grants no permissions and runs
no code.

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
