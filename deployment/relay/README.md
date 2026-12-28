# Host an inf.codes relay

The [relay](../../apps/relay) forwards encrypted messages between two devices.
Both open outbound WebSocket connections, so you don't need to open ports on
either device. The relay sees IP addresses, tokens and traffic volume. Chat
history and shared Noise keys stay on the devices.

If you just want to [pair a phone](../../README.md#continue-on-your-phone),
inf.codes already provides a public relay. Use this guide to run your own.

## Try it on localhost

You'll need Git, Docker with BuildKit, a recent Compose plugin and a free port
`8787`. Run these commands from the repository root in one shell. The
[Dockerfile](Dockerfile) builds the Rust binary from the committed files at `HEAD`.

```sh
export RELAY_TAG="$(git rev-parse HEAD)"
git archive "$RELAY_TAG" | docker build -f deployment/relay/Dockerfile \
  -t "inf-codes-relay:$RELAY_TAG" -
```

[Compose](compose.yaml) enables public pairing and requires a readable file
even with no preconfigured pairs. Use a fresh file containing only `[]` for
this test. **Never make real credentials world-readable.**

```sh
export COMPOSE_FILE=deployment/relay/compose.yaml
export COMPOSE_PROJECT_NAME=inf-relay-local
export RELAY_CONFIG_FILE="$(mktemp)"
printf '[]\n' > "$RELAY_CONFIG_FILE"
chmod 0444 "$RELAY_CONFIG_FILE"

docker compose up --detach --no-build --wait --wait-timeout 45
docker compose ps
docker compose port relay 8787
```

Expect one `healthy` container and `127.0.0.1:8787`. The health check requests
a WebSocket upgrade at `ws://127.0.0.1:8787/v1/state` without a token.
**HTTP 401 means the request reached the relay's authentication check.**

With Rust installed, run the [public pairing test](../../apps/relay/tests/public.rs)
against this local container. It waits for `ready`, sends a binary frame,
checks that only the paired device receives it and tests reconnection.

```sh
cargo test --locked -p inf-codes-relay --test public compose_accepts_new_public_pairs -- --ignored
```

Check `docker compose logs relay` if startup fails. Run `docker compose stop`
when finished. Use a fresh shell for the server setup so the temporary file
and Compose project name stay local to the test.

## Connect your own devices

Choose a hostname you control, such as `relay.example.com`. Clients require
`wss://` outside loopback and the exact path `/v1/state`, with no query string
or trailing slash. Both devices must reach the same relay process. Replacing
that process disconnects them and clients reconnect.

### 1. Create a private group

On a trusted computer, use the Bun version in [package.json](../../package.json).
From a private checkout, replace the example hostname and run this once.

```sh
bun run relay:pair wss://relay.example.com/v1/state desktop --phone mobile
```

The [pairing tool](../../packages/relay/pairing/pair.ts) creates
`.inf.codes.local/` and refuses to overwrite an existing directory.
For a custom URL it always generates static pairs, even if your relay permits
public pairing. Omitting the URL selects the [hosted relay](../../packages/relay/production-url.txt)
and produces no `relay.json`.

| File           | Where it belongs                                                      |
| -------------- | --------------------------------------------------------------------- |
| `relay.json`   | Send only this file to the relay host over a private channel.         |
| `desktop.json` | Keep on the computer running inf.codes.                               |
| `mobile.txt`   | Place beside the computer configuration to show the phone invitation. |

Keep all three files out of Git, logs and container images. A group invitation
grants ongoing access to chats and terminals. Hiding the QR code does not revoke it.

### 2. Restrict the relay to your group

On the Linux host, build the image using the first command block above.
Install `relay.json` at `/etc/inf-codes/relay/relay.json` with owner `root:10001`
and mode `0440` inside a root-owned directory with mode `0700`. Compose mounts
the file read-only at `/etc/inf-codes/relay.json` for UID `10001`.
Set `RELAY_CONFIG_FILE` to an absolute path to change the host file.

**The supplied Compose file allows anyone to create a pair.** To admit only
the pairs in your file, save this override as `/etc/inf-codes/relay/private.yaml`.
Setting a variable in the host shell alone won't change the literal value in Compose.

```yaml
services:
  relay:
    environment:
      INF_CODES_RELAY_PUBLIC: "0"
```

Run as an administrator from the repository root with `RELAY_TAG` set to the
image tag you built. Use the same two files for subsequent Compose commands.

```sh
docker compose -f deployment/relay/compose.yaml -f /etc/inf-codes/relay/private.yaml \
  up --detach --no-build --wait --wait-timeout 45
```

Private mode requires a nonempty array of pairs. Each `left` and `right`
token must be unique and contain 64 hexadecimal characters. The [binary](../../apps/relay/src/main.rs)
defaults to private mode. In public mode (`INF_CODES_RELAY_PUBLIC=1`), static
pairs still work and the relay keeps new public pairs in memory only.

### 3. Set up TLS and verify the connection

1. Point DNS at the server. Keep port `8787` on loopback. Adapt the
   [HTTP](nginx/relay-http.conf) and [HTTPS](nginx/relay-https.conf) server names,
   redirect and certificate paths. Check for conflicting nginx default servers.
2. Enable HTTP on port 80. Obtain a certificate with Certbot using the webroot
   `/var/www/letsencrypt`. Enable HTTPS on port 443 and forward `Upgrade`,
   `Connection` and `Authorization` to `127.0.0.1:8787`. Run `nginx -t` before
   each reload. Set up automatic renewal and test the reload hook.
3. Replace the hostname and run this curl command from another machine.
   Expect the same `401` as in the local health check.

```sh
curl -sS --http1.1 -o /dev/null -w '%{http_code}\n' https://relay.example.com/v1/state \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='
```

On the computer, set `INF_CODES_NODE_CONFIG` to the absolute path of
`desktop.json` or install it as `node.local.json` in the app configuration
directory. Restart inf.codes and open **Settings → Inf Devices → Phones**.
Choose **Show QR code** for `mobile` and scan it on your phone. The separate
**Connect phone** button is available only on the hosted relay.

In a test chat, select **No assistant** and send a note from the phone.
Check that it appears on the computer. Take the phone offline, add a note on
the computer and check that the phone shows it after reconnecting.

## Limits and connection errors

- A second connection with credentials already in use gets `409`. At 1,024
  active public pairs, new pairs get `503`. The second device can still join
  an existing pair. The relay frees the slot when both sides disconnect.
- The [relay](../../apps/relay/src/lib.rs) allows 4 MiB/s in each direction
  with a 1 MiB burst. Each binary frame counts for at least 1 KiB.
- The nginx example limits each IP to 64 connections and 10 upgrades per
  second with a burst of 40. Exceeding those limits returns `429`. Compose
  also caps CPU, memory, processes and log size.

## Relay deployments for inf.codes

<details>
<summary>Maintainer setup, verification and rollback</summary>

The [workflow](../../.github/workflows/relay.yml) tests the Rust code and the
container with synthetic credentials. Relay changes on `main` deploy after
verification, independently of the [sites](../sites/README.md). Pull requests
and README-only changes here never deploy. For a manual run on `main`, choose
`relay` for the relay alone, `sites` for the sites or `all` for both.

For automatic runs the [service checks](../../.github/service_inputs.py)
compare both Git revisions. Cargo parses every workspace manifest, but changes
to app dependencies can skip relay verification and deployment when only
edges between existing packages change outside the relay and sync dependency
graph. Changes to package identities, build targets or ambiguous inputs keep
verification enabled.

The host rejects older releases when any Cargo manifest or lockfile changes.
Before skipping such a push on `main`, CI also compares the new revision with
the latest `relay-production` deployment recorded by GitHub Actions. If that
deployment is unconfirmed or an earlier relay change still needs to ship, the
new push runs verification and deployment. Pull requests do not query deployment
history. Run `python3 -B .github/service_inputs_test.py -b` from the repository
root with Python 3.11 or later. No package install is needed.

The production host uses the public Compose configuration. Before enabling
the [deployment service](host/inf-relay-deploy@.service), install the reviewed
`compose.yaml` in `/opt/inf-codes/relay`, initialize a bare `source.git` there and
record `RELAY_TAG` in `.env`. Start that revision with a protected `relay.json`
and verify HTTPS. The service needs a working previous release for rollback.

- Restrict the `relay-production` runner group to this public repository and
  `inf-codes/inf/.github/workflows/relay.yml@refs/heads/main`. Restrict the
  `relay-production` environment to `main`. Set its `RELAY_CONFIG_JSON` secret
  to the existing static pair list or `[]` for a new public relay. After changing
  the secret, run the workflow for `relay`.
- Verify the Linux x64 runner's SHA-256 before installing it. Use Python 3,
  label `inf-relay` and a dedicated user `inf-runner`. Apply the
  [systemd override](host/runner.conf) before starting the runner service.
  Keep the runner out of sudoers and the Docker group.
  It passes the SHA and configuration through a [local socket](host/inf-relay-deploy.socket).
- As an administrator, install [deploy.sh](host/deploy.sh) as
  `/usr/local/sbin/inf-relay-deploy` with mode `0755` and both units in `/etc/systemd/system/`.
  Run `systemctl daemon-reload` and `systemctl enable --now inf-relay-deploy.socket`.
  The service uses Git, Bash, jq, curl and Docker Compose.

The service fetches public `main`, rejects stale relay revisions and compares
Compose with the installed copy. Install reviewed host files before deploying
changes. Keep the [build context](Dockerfile.dockerignore) in sync with the
Cargo workspace. A failed startup or HTTPS probe restores the previous
image and configuration. Check `docker compose ps` and `docker compose images`
in `/opt/inf-codes/relay` and inspect `journalctl -u 'inf-relay-deploy@*' -n 40`.

</details>
