# Plugin marketplace

## Submit a community plugin

Open a [plugin issue](https://github.com/inf-codes/inf/issues/new?template=plugin.yml)
with a public GitHub repository URL. Include a repository-relative manifest
path if the compiled manifest lives in a subdirectory. You can also send a PR
containing one file, for example `plugins-marketplace/sources/alice.notes.json`.

```json
{
  "repository": "https://github.com/alice/example-notes",
  "manifest": "dist/plugin.json"
}
```

The example is illustrative. The default manifest path is `plugin.json`. The
plugin ID must start with the lowercased GitHub owner followed by a dot.
The `inf` and `inf-codes` publishers are reserved. Keep source code and release
artifacts in your repository. For each stable release, commit a compiled
`plugin.json` and a self-contained `server.js` in the same directory.

```json
{
  "id": "alice.notes",
  "version": "1.0.0",
  "entries": { "server": "server.js" },
  "permissions": ["db.own"],
  "methods": ["list"],
  "migrations": [
    {
      "version": 1,
      "sql": ["CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)"]
    }
  ]
}
```

Bundle your TypeScript or JavaScript with the public SDK before submitting.
The server module must export a default function with all dependencies bundled.
The optional `schemas` field uses Core's closed input schemas. Public bundles
can request `db.own`, `values.own`, `chats.read`, `chats.write`, `messages.read`,
`turns.read`, `turns.write`, and scoped `rpc:plugin/method` access.
The review covers the whole permission list. Community views, native binaries,
providers, jobs and secret bindings are outside the current publication flow.
Core validates the bundle again before activation.

## Review a submission

Run the importer from a trusted checkout. It writes one candidate to stdout.
It reads public GitHub metadata and pinned raw files with bounded GETs, no
redirects and no authentication. It never checks out, installs, evaluates or
builds third-party JavaScript. The importer resolves the latest stable release
tag to a commit unless a reviewer supplies a full `--commit` SHA.

```sh
bun plugins-marketplace/cli.ts import https://github.com/alice/example-notes --manifest dist/plugin.json > candidate.json
```

Review ownership, source code, the published bundle, migrations and permissions
at that exact commit. Verify the SHA-256 values against the reviewed bytes.
A static import scan is only a packaging check. Keep proposals in `sources/`.
The offline generator excludes proposals without a separate approval.

The maintainer list in `reviewers.json` maps GitHub logins to pinned 32-byte
Ed25519 public keys in standard Base64. It starts empty. Protect that file,
the generator and the publishing branch with maintainer review. Never provide
signing secrets to code from an external PR. Keep review and publishing keys
separate. Use private, owner-only PKCS#8 PEM files outside this checkout.

```sh
MARKETPLACE_REVIEW_KEY_FILE=/private/path/review.pem bun plugins-marketplace/cli.ts approve candidate.json --reviewer maintainer --pull 123 > plugins-marketplace/reviews/alice.notes.json
```

The signature binds the reviewer, PR number, normalized source, repository,
commit, version, permissions and exact artifact digests. A publisher cannot
approve their own submission. Every new release requires a fresh approval.
An owner change, moved manifest, altered hash or expanded permission set
invalidates a previous approval.

## Generate and publish

Set a higher integer in `revision.json` for each publication. The offline
generator combines the reviewed entries with local `plugins/*/plugin.json`
and their source files. It sorts entries by ID and emits the same bytes from
the same inputs. Official source URLs are repository-relative paths.
The local distribution policy decides which plugins must remain active.
Updating an official view still requires a separately signed UI release.

```sh
bun plugins-marketplace/cli.ts generate
bun plugins-marketplace/cli.ts check
bun test plugins-marketplace/tests
MARKETPLACE_SIGNING_KEY_FILE=/private/path/publisher.pem bun plugins-marketplace/cli.ts sign
MARKETPLACE_PUBLIC_KEY='<pinned public key>' bun plugins-marketplace/cli.ts verify
```

The offline signer checks that the generated [index](marketplace.json)
matches its inputs. It signs the **exact file bytes**, including the final
newline. `marketplace.json.sig` holds the standard Base64 representation of
the 64-byte Ed25519 signature. The command prints only the public key.
Publish the index and its detached signature together. Pin the public key
independently in Core's trust configuration. The repository's initial source
index is unsigned until a trusted publisher supplies a key.

The [JSON schema](schema.json) describes the wire format. Community artifacts
use immutable raw GitHub URLs and lowercase SHA-256 hashes. The client must
verify index signature and revision, then verify both artifacts against the
same signed entry before passing them to the isolated server runtime.

## Publish an official view

The default `views.json` is empty. Only views in the client's
[distribution policy](../packages/ui-runtime/distribution.json) can receive
UI updates. The index key authenticates the catalog. A separate P-256 key
authenticates the JavaScript, CSS and complete manifest of each UI release.

1. On the trusted publisher machine, set `INF_VIEW_KEY_DIR` to a private
   directory outside the checkout. Run `bun run views:keygen` once for a
   new publisher. Reuse that key for updates. Copy only `publisher.pub`
   to `plugins-marketplace/view-publisher.pub`. The client build must pin
   the same public key by reading `publisher.pub` from its own
   `INF_VIEW_KEY_DIR`. The build machine only needs the public file.
2. Bump the official plugin's version and run `bun run views:pack inf.chat-list`
   for that view. Copy the exact bytes of
   `$INF_VIEW_KEY_DIR/catalog/inf.chat-list.json` to
   `plugins-marketplace/views/inf.chat-list.json`. If `INF_VIEW_CATALOG` is
   set, the signed file is written there instead.
3. Publish the envelope in a release commit first. Record its full lowercase
   commit SHA in `views.json`. The following example uses a placeholder SHA.

   ```json
   { "inf.chat-list": "0123456789abcdef0123456789abcdef01234567" }
   ```

4. Increase the index revision and run the generation and signing commands
   above. The offline generator verifies each publisher signature and compares
   the signed manifest with the local plugin manifest. It records the envelope
   digest, byte length and immutable URL. It never evaluates the JavaScript or
   checks the remote commit. Verify that the published bytes match the digest
   before releasing the signed index. A release can include up to 32 views
   of at most 1 MiB each.

For a local mirror, copy the envelope to `artifacts/<view SHA-256>` alongside
the other artifacts. Core checks its digest against the signed index and
returns the original envelope through `market.views`. The client verifies
the P-256 signature independently before considering the update.

## Configure a Core profile

Use the application's existing private profile directory. Create a
`marketplace` subdirectory owned by the profile user. Put the publisher's
previously verified public key in `marketplace/trust.json`. This is the index
publisher's Ed25519 key. Reviewer keys and the view publisher's P-256 key
have separate purposes.

For a **local mirror**, omit `url` entirely.

```json
{ "publicKey": "<standard Base64 of the raw 32-byte Ed25519 key>" }
```

The expected layout is shown below.

```text
<profile>/
  marketplace/
    trust.json
    marketplace.json
    marketplace.json.sig
    artifacts/
      <manifest SHA-256>
      <server SHA-256>
```

Copy the signed index and signature without any reformatting. Place each
reviewed UTF-8 artifact under its exact lowercase SHA-256 digest without a
filename extension. For example, copy the released `dist/plugin.json` bytes
to the path given by that entry's `manifest` digest. Repeat for `server.js`.
Use the publisher's original bytes, including line endings. The entry must
still name the immutable raw GitHub URLs. The local mirror changes the source
of bytes without weakening checks on the signed release.

For an **online index**, include an HTTPS URL on the raw GitHub host. Core
fetches the signature at the same URL with `.sig` appended. The following URL
is an example configuration for a published catalog.

```json
{
  "publicKey": "<standard Base64 of the raw 32-byte Ed25519 key>",
  "url": "https://raw.githubusercontent.com/inf-codes/inf/main/plugins-marketplace/marketplace.json"
}
```

Open **Plugins** and choose **Check for updates**. Review the complete
permission list, then choose **Install** or **Update**. The local RPC equivalents
are `market.list` with an empty object, `market.install` with `id`, `version`
and `revision` from that listing, and `market.enable` with `id` and `enabled`.
A changed revision or permission mismatch requires a fresh review. Core stores
the signed active release locally and verifies it again on restart. Disabling
a plugin preserves its private data. A failed transactional migration keeps
the previous release and its rows active.

For an isolated end-to-end check, build Core and run the fixture tests.
The browser variant additionally needs Chrome. Both use a synthetic package,
a fresh private profile and an ephemeral signing key.

```sh
bun run build:core
bun test apps/core/tests/marketplace.test.ts
INF_MARKET_BROWSER=1 bun test apps/core/tests/marketplace.test.ts
```
