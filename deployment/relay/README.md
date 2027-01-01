# Relay deployments for inf.codes

The shared [inf-relay](../../apps/relay/README.md) endpoint is
`wss://relay.inf.codes/v1`. Its process binds to `127.0.0.1:7766` on a Linux
host. Nginx terminates TLS. Keep one process for all networks using this address.
Routing state is transient. A deployment interrupts connections and clients
reconnect with new sessions.

Enroll clients using the
[owner-approved flow](../../packages/transport/README.md#enroll-and-revoke).
Neither the image nor the deployment job needs device profiles, room tokens
or a GitHub secret. The v1 router accepts public connections and verifies
control of routing keys. Membership checks happen on the clients.

## Run the relay locally

Use a Linux host with Docker, BuildKit and Compose. Keep port `7766` free.
From the repository root, build and start the `inf-relay-v1` project.

```sh
docker compose -f deployment/relay/compose.yaml up -d --build --wait
docker compose -f deployment/relay/compose.yaml ps
```

Compose builds the current working tree and tags the image with `RELAY_TAG`,
which defaults to `local`. The health check expects a WebSocket upgrade on
`/v1`. To stop the local service, use
`docker compose -f deployment/relay/compose.yaml stop`.

## Production runner

[Relay](../../.github/workflows/relay.yml) and [Sites](../../.github/workflows/sites.yml)
share a dedicated Ubuntu x64 runner in the `relay-production` group. Use labels
`self-hosted`, `linux`, `x64` and `inf-relay`. Restrict this group to
`inf-codes/inf` and these two workflow references.

- `inf-codes/inf/.github/workflows/relay.yml@refs/heads/main`
- `inf-codes/inf/.github/workflows/sites.yml@refs/heads/main`

Protect `main` and restrict the separate `relay-production` and
`sites-production` environments to that branch. Keep pull request checks on
the build runners. Review workflow, Dockerfile and Compose changes before
merging them.

### Configure rootless Docker once

Run the Actions runner and its dedicated rootless Docker daemon as
`inf-runner`. Keep this account outside the `docker` and `sudo` groups.
The production host uses Docker Engine 29.10.2 and Compose v5.8.1. Install
Docker with Buildx and the Compose plugin from Docker's Ubuntu packages.
As the host administrator, install the rootless dependencies and allow the
user service to run after logout.

```sh
apt-get install uidmap slirp4netns docker-ce-rootless-extras
loginctl enable-linger inf-runner
```

Check that `inf-runner` has subordinate UID and GID ranges in `/etc/subuid` and
`/etc/subgid`. Run the following in a login session as `inf-runner`.

```sh
dockerd-rootless-setuptool.sh install
systemctl --user enable --now docker
docker --context rootless info
docker --context rootless compose version
```

Install the [runner drop-in](host/runner.conf) as `isolation.conf` in the
runner's systemd service drop-in directory. Check the runner home path first.
Reload systemd and restart the idle runner. On Ubuntu, `tar` needs `openat2`
to extract Actions packages. Keep `NoNewPrivileges=yes` and the empty capability
set while allowing this call.

Confirm the runner can use this same `rootless` context. When moving from a
previous installation, stop the old instance of each service before starting
its replacement on the same port. Check the [site ports](../sites/README.md)
and the relay listener on host loopback.

### Configure nginx

From `deployment/relay`, install the TLS virtual host snippets as the host
administrator.

```sh
install -m 0644 nginx/relay-v1-zones.conf /etc/nginx/conf.d/inf-relay-v1-zones.conf
install -m 0644 nginx/relay-v1.conf /etc/nginx/snippets/inf-relay-v1.conf
```

Ensure nginx loads the zones file **once** at `http` scope. Inside the
existing HTTPS `server` for `relay.inf.codes`, add the following include.

```nginx
include /etc/nginx/snippets/inf-relay-v1.conf;
```

The snippet rejects queries, aliases and non-upgrade requests. It uses
separate per-address rate and connection limits. Confirm that the TLS
listener accepts connections on loopback with SNI for this hostname.

```sh
nginx -t && systemctl reload nginx
```

## Deploy and verify

Verified changes on `main` update the relay independently of the sites.
For a manual release, select **Actions → Relay → Run workflow** and choose
`main`. To reproduce the deployment as `inf-runner`, run these commands from
the root of the verified checkout.

```sh
export RELAY_TAG="$(git rev-parse HEAD)"
docker --context rootless compose -f deployment/relay/compose.yaml up -d --build --wait
docker --context rootless compose -f deployment/relay/compose.yaml ps
```

Check that the container is healthy and its image tag matches the GitHub SHA.
Confirm nginx can reach `127.0.0.1:7766` on the host. Pair two test devices over
`wss://relay.inf.codes/v1` and verify a round trip from outside the host.

### Roll back the relay

Use the previous verified checkout so the Compose configuration matches the
image. From its root, confirm the image exists in the rootless daemon and
start it. Repeat the checks above and fix `main` before redeploying.

```sh
export RELAY_TAG="$(git rev-parse HEAD)"
docker --context rootless image inspect "inf-relay-v1:$RELAY_TAG"
docker --context rootless compose -f deployment/relay/compose.yaml up -d --no-build --wait
```
