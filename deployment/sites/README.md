# Run the inf.codes website and help center

This [Compose project](compose.yaml) runs two Next.js apps from the same Git commit.
You can preview both on your machine without a domain, TLS certificate or
[relay](../relay/README.md).

| Service                   | Local URL                  | What it serves                                 |
| ------------------------- | -------------------------- | ---------------------------------------------- |
| [`web`](../../apps/web)   | <http://127.0.0.1:3100/en> | Website, privacy policy and download redirects |
| [`docs`](../../apps/docs) | <http://127.0.0.1:3101/en> | Help center and search API                     |

## Run both sites locally

You'll need Git, Bash, Docker with BuildKit and a recent Compose plugin.
Keep ports `3100` and `3101` free. Run these commands from the repository root
in the same shell.

```sh
export COMPOSE_FILE=deployment/sites/compose.yaml
export COMPOSE_PROJECT_NAME=inf-sites-local
export SITES_TAG="$(git rev-parse HEAD)"

deployment/sites/host/build.sh "$SITES_TAG"
docker compose up --detach --no-build --wait --wait-timeout 60
docker compose ps
```

Look for two `healthy` containers. Open the links above, then search for
`Codex` in the help center. Select a result and check that it opens an English
guide. Both sites serve Russian at `/` and English at `/en`.

The [build script](host/build.sh) uses `git archive`, so it skips uncommitted
edits. The [Dockerfile](Dockerfile) installs dependencies with Bun and builds
standalone images for `inf-codes-web` and `inf-codes-docs`. Compose expects
both images locally. To preview a new commit, repeat the block above so
`SITES_TAG` matches the full 40-character commit ID.

### Check the pages and search

With curl and jq, expect `200` twice, then `true` for at least one search
result whose URL starts with `/en/`.

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/en
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3101/en/mobile
curl -fsS 'http://127.0.0.1:3101/api/search?query=Codex&locale=en' |
  jq -e 'any(.[]; .url | startswith("/en/"))'
```

For the [browser tests](../../apps/web/tests/sites.browser.ts), install Chrome
and the Bun version in [package.json](../../package.json). The tests cover both
languages, mobile layouts, previews, links, sitemaps and search.

```sh
bun install --ignore-scripts --frozen-lockfile --filter web
bun test ./apps/web/tests/sites.browser.ts
```

Run `docker compose logs web docs` to investigate failures and
`docker compose stop` when you finish the preview.

## Serve the sites on your own domains

Keep both Next.js servers running. The website [looks up installers](../../apps/web/app/download/[platform]/route.ts)
on GitHub, and the help center handles [search](../../apps/docs/app/api/search/route.ts)
on the server. Both routes require more than the static assets.

**Changing the proxy leaves links and metadata pointing at inf.codes.**
For a fork, review the [website URLs](../../apps/web/app/content.ts),
[help center origin](../../apps/docs/lib/site.ts) and
[link back to the website](../../apps/docs/app/[[...slug]]/layout.tsx) before
building. The browser tests accept `WEB_URL` and `DOCS_URL` to select the
servers to visit. They still expect the original canonical URLs and links.

1. Use the local setup above to start both containers on your server. Point
   two hostnames at it. In the [HTTP configuration](nginx/sites-http.conf),
   replace both server names. Serve the ACME challenge from `/var/www/letsencrypt`
   on port 80. Check `nginx -t` before reloading nginx.
2. Obtain one certificate covering both names. With Certbot, use the webroot above.
   Set the certificate and key paths in [inf-sites.conf](nginx/inf-sites.conf)
   and install it in `/etc/nginx/snippets/`.
3. Update both server names in the [HTTPS configuration](nginx/sites-https.conf).
   On port 443, proxy the website to `127.0.0.1:3100` and the help center,
   including `/api/search`, to `127.0.0.1:3101`. Both containers listen on
   port `3000` internally. Keep the published ports on loopback.
4. Run `nginx -t && systemctl reload nginx` on a systemd host. Configure
   Certbot to run that check and reload after renewal. Test with
   `certbot renew --dry-run --run-deploy-hooks` and repeat the page and
   search checks over HTTPS.

## Site deployments for inf.codes

<details>
<summary>Maintainer setup, verification and rollback</summary>

The [Sites workflow](../../.github/workflows/sites.yml) builds both images and
checks the sites in Chrome. Site changes on `main` deploy both sites together,
independently of the relay. Pull requests and README-only changes here
never deploy. For a manual deployment, select **Actions → Sites → Run workflow**
and choose `main`. This workflow has no target selector and runs only the two
site builds and their checks. Both `apps/web` and `apps/docs` must be available
at the selected revision.

Keep shared UI changes in the site checks. The docs import
[globals.css](../../packages/ui/src/styles/globals.css), which tells Tailwind
to scan all of `packages/ui/src` in the image. Even a component imported only
by the desktop app can change the CSS served by the docs.

The sites use the [restricted runner](../relay/README.md#relay-deployments-for-infcodes)
and a separate `sites-production` environment limited to `main`. The runner
sends only the commit SHA to the [systemd socket](host/inf-sites-deploy.socket).
The sites need no deployment secret.

When migrating from the combined workflow, add
`inf-codes/inf/.github/workflows/sites.yml@refs/heads/main` to the selected
workflows for runner group `relay-production`. Keep the existing
`inf-codes/inf/.github/workflows/relay.yml@refs/heads/main` entry for Relay.
Keep the group restricted to `inf-codes/inf`. On an existing host, install
the reviewed [deployment script](host/deploy.sh) at
`/opt/inf-codes/sites/host/deploy.sh` as root with mode `0700` before the first
release from Sites. Its revision check now follows `sites.yml`. The site
socket, environment, image names and ports stay the same.

Prepare nginx and Certbot as above. Leave ports `3100` and `3101` free for
the [service](host/inf-sites-deploy@.service). It needs Git, Docker Compose,
Bash, curl and jq. On the Linux host, run the following as an administrator
from the reviewed `deployment/sites` directory.

```sh
dest=/opt/inf-codes/sites
install -d -m 0700 "$dest" "$dest/host"
install -m 0600 Dockerfile Dockerfile.dockerignore compose.yaml "$dest/"
install -m 0700 host/build.sh host/deploy.sh "$dest/host/"
install -m 0644 host/inf-sites-deploy.socket host/inf-sites-deploy@.service /etc/systemd/system/
test -d "$dest/source.git" || git init --bare --initial-branch=main "$dest/source.git"
systemctl daemon-reload
systemctl enable --now inf-sites-deploy.socket
```

The [deployment script](host/deploy.sh) fetches public `main` independently.
It rejects stale site revisions and checks both scripts, the Dockerfile, its
[ignore file](Dockerfile.dockerignore) and Compose against the installed copies.
Update those copies before deploying changes to them.

The service records `SITES_TAG` in `.env` only after both sites and search pass.
If activation or a probe fails, it restores the previous pair of images or stops
both containers on the first deployment. If you find a regression later,
open a pull request that reverts the change. Merge it into `main` after the
required checks pass.

From `/opt/inf-codes/sites`, compare both image tags in `docker compose ps`
with the workflow SHA. Check `journalctl -u 'inf-sites-deploy@*' -n 40` for
failures. To test the public sites, run the browser tests from the repository
root with `WEB_URL=https://inf.codes` and `DOCS_URL=https://docs.inf.codes`.

</details>
