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

## Choose where the reader starts

- The [SDK home](content/docs/index.en.mdx) sends first-time authors through one Scratchpad tutorial. The order in [tutorial/meta.en.json](content/docs/tutorial/meta.en.json) drives the homepage, sidebar and step links. The original [/quickstart](https://docs.inf.codes/en/quickstart) URL is the first step. The [second step](content/docs/tutorial/save.en.mdx) embeds the same [sources](examples/scratchpad) that make up [starter.zip](https://docs.inf.codes/starter.zip).
- Keep that path continuous. The first save gives `Hello` at revision 1. Version 1.0.1 adds **Reset draft** without touching the server. Saving `Hello again` gives revision 2. A new profile receives the code with an empty note. Check these values when changing the CLI or distribution guide.
- Outside the tutorial, lead with a task, the installation mode, what to put in each file and an observable result. For a runnable folder example, list the exact source files in [starter.ts](lib/starter.ts) and link to `/examples/<name>.zip` in both translations. The archive and the displayed code must share the same source files.
- Keep product help under [app/meta.en.json](content/docs/app/meta.en.json). The app and SDK sidebars use [one page tree](lib/navigation.ts) and keep their original public routes.

## Edit a guide

- Add matching `topic.mdx` and `topic.en.mdx` files under [content/docs](content/docs). Use the same slug in both languages and supply a title and description. Update `meta.json` and `meta.en.json` in the same directory.
- Link to `/topic` or `/en/topic` for the current locale. Keep existing product guide URLs and anchors working. The website links to them.
- Use MDX `<include>` for runnable examples. TypeScript checks them against the workspace SDK.
- `bun run test:docs` checks navigation order, links, translation parity, reference coverage and the tutorial edits. It compiles each download with the isolated plugin compiler and exercises Scratchpad RPC handlers with an in-memory store.
- For the [server-only walkthrough](content/docs/release/local.en.mdx), run `bun run build:core` and `bun --no-macros apps/docs/examples/server-check.ts` from the repository root. The check creates a fresh test profile and queries two synthetic chat titles.

## Update the API reference

After changing a public SDK type or export, regenerate the declarations with the workspace TypeScript compiler.

```sh
bun run --cwd apps/docs api:sync
bun run test:docs
```

[The generator](scripts/reference.ts) reads the package entry points of [plugin-sdk](../../packages/plugin-sdk) and [ui-runtime](../../packages/ui-runtime). Commit [the snapshot](lib/api.generated.json) with the SDK change. The production image builds from a restricted set of workspace files and reads the snapshot directly. The tests compare it with the current packages.

Record the minimum channel, required grants and guide path in [access.ts](lib/access.ts). Add an action or short definition in both languages in [captions.ts](lib/captions.ts). [Reference search](lib/reference.ts) also uses those descriptions and supplies direct links to exact symbol matches in site search. Verify grants against Core and the installation policy. Describe invocation restrictions and an example in both languages. Add package-local parameter shapes in `supportingTypes` if a new declaration depends on them.

## Release

[The Sites workflow](../../.github/workflows/sites.yml) builds standalone images for the site and docs and checks them in Chrome. On `main`, the production runner passes the verified revision to the local release service. See [the deployment guide](../../deployment/sites) for host setup and health checks.
