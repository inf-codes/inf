# Run the inf.codes website and help center

This [Compose project](compose.yaml) runs two Next.js apps from the same Git commit.
You can preview both on your machine without a domain, TLS certificate or
[relay](../relay/README.md).

| Service                   | Local URL                  | What it serves                                 |
| ------------------------- | -------------------------- | ---------------------------------------------- |
| [`web`](../../apps/web)   | <http://127.0.0.1:3100/en> | Website, plugin catalog and download redirects |
| [`docs`](../../apps/docs) | <http://127.0.0.1:3101/en> | Help center and search API                     |

## Run both sites locally

Use Docker with BuildKit and Compose. Keep ports `3100` and `3101` free.
From the repository root, build and start both services.

```sh
docker compose -f deployment/sites/compose.yaml up -d --build --wait
docker compose -f deployment/sites/compose.yaml ps
```

Look for two `healthy` containers. Open the [plugin catalog](http://127.0.0.1:3100/en/plugins)
and search for `Codex`. In the help center, repeat the search and open an
English guide. Both sites serve Russian at `/` and English at `/en`.

Compose builds the `inf-codes-sites` project from the current working tree.
The [Dockerfile](Dockerfile) uses Bun to build `inf-codes-web` and
`inf-codes-docs`. Both images use `SITES_TAG`, which defaults to `local`.
Repeat the same command after edits.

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

Run `docker compose -f deployment/sites/compose.yaml logs web docs` to investigate
failures and `docker compose -f deployment/sites/compose.yaml stop` to stop the preview.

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

The [Sites workflow](../../.github/workflows/sites.yml) builds both images and
checks the sites in Chrome. Verified site changes on `main` update the website
and documentation together, independently of the relay. After merging a signed
catalog, [Official plugins](../../.github/workflows/official-plugins.yml)
dispatches Sites on `main` to update the public listings. For a manual deployment,
select **Actions → Sites → Run workflow** and choose `main`.

Configure nginx as above and use the [production runner](../relay/README.md#production-runner)
with the `sites-production` environment restricted to `main`. The runner uses
the verified checkout directly. To reproduce a deployment as `inf-runner`,
run these commands from the root of that checkout.

```sh
export SITES_TAG="$(git rev-parse HEAD)"
docker --context rootless compose -f deployment/sites/compose.yaml up -d --build --wait
docker --context rootless compose -f deployment/sites/compose.yaml ps
```

Confirm both containers are healthy and their image tags match the GitHub SHA.
Run the browser checks above with `WEB_URL=https://inf.codes` and
`DOCS_URL=https://docs.inf.codes` to verify public access.

### Roll back both sites

Use the previous verified checkout so the Compose configuration matches the
images. From its root, confirm both images exist in the rootless daemon and
start them together. Repeat the checks above and fix `main` before redeploying.

```sh
export SITES_TAG="$(git rev-parse HEAD)"
docker --context rootless image inspect "inf-codes-web:$SITES_TAG" "inf-codes-docs:$SITES_TAG"
docker --context rootless compose -f deployment/sites/compose.yaml up -d --no-build --wait
```
