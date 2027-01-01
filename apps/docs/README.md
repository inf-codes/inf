# inf.codes documentation

[docs.inf.codes](https://docs.inf.codes) serves the plugin SDK and product guides. The site uses Next.js, Fumadocs UI and Fumadocs MDX. Russian pages start at `/` and English pages at `/en`. Each translation has its own search index, navigation and canonical URL.

## Build and check

Use the Bun version in the root `package.json`. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run test:docs
bun run build:docs
bun run --cwd apps/docs start
```

The last command serves the production build at [localhost:3101](http://127.0.0.1:3101). With Chrome installed and the site running, check both languages in another terminal.

```sh
bun test ./apps/web/tests/sites.browser.ts -t 'docs in|every page in https://docs'
```

## Edit a guide

- Add matching `topic.mdx` and `topic.en.mdx` files under [content/docs](content/docs). Use the same slug in both languages and supply a title and description. Update `meta.json` and `meta.en.json` in the same directory.
- Link to `/topic` or `/en/topic` for the current locale. Keep existing product guide URLs and anchors working. The website links to them.
- Use MDX `<include>` for runnable examples. The [first plugin](content/docs/quickstart.en.mdx) embeds the same [Scratchpad sources](examples/scratchpad) served in [starter.zip](https://docs.inf.codes/starter.zip). The ZIP route uses an explicit allowlist. TypeScript checks the examples against the workspace SDK.
- `bun run test:docs` checks navigation, translations, links, reference coverage and example compilation. It also packages Scratchpad with the isolated plugin compiler and exercises its RPC handlers with an in-memory store.

## Update the API reference

After changing a public SDK type or export, regenerate the declarations with the workspace TypeScript compiler.

```sh
bun run --cwd apps/docs api:sync
bun run test:docs
```

[The generator](scripts/reference.ts) reads the package entry points of [plugin-sdk](../../packages/plugin-sdk) and [ui-runtime](../../packages/ui-runtime). Commit [the snapshot](lib/api.generated.json) with the SDK change. The production image builds from a restricted set of workspace files and reads the snapshot directly. The tests compare it with the current packages.

Record the minimum channel, required grants and guide path in [access.ts](lib/access.ts). Verify grants against Core and the installation policy. Describe invocation restrictions and an example in both languages. Add package-local parameter shapes in `supportingTypes` if a new declaration depends on them.

## Release

[The Sites workflow](../../.github/workflows/sites.yml) builds standalone images for the site and docs and checks them in Chrome. On `main`, the production runner passes the verified revision to the local release service. See [the deployment guide](../../deployment/sites) for host setup and health checks.
