# Relay deployments for inf.codes

The shared [inf-relay](../../apps/relay/README.md) endpoint is
`wss://relay.inf.codes/v1`. Its process binds to `127.0.0.1:7766` on a Linux
host. Nginx terminates TLS. Keep one process for all networks using this address.
Routing state is transient. A deployment interrupts connections and clients
reconnect with new sessions.

## Migration and isolation

| Resource             | Existing service             | New relay                       |
| -------------------- | ---------------------------- | ------------------------------- |
| Exact WebSocket path | `/v1/state`                  | `/v1`                           |
| Loopback port        | 8787                         | 7766                            |
| Compose project      | `inf-codes`                  | `inf-relay-v1`                  |
| Host directory       | `/opt/inf-codes/relay`       | `/opt/inf-codes/relay-v1`       |
| Activation socket    | `/run/inf-relay-deploy.sock` | `/run/inf-relay-v1-deploy.sock` |

Leave the legacy service, its secrets, its nginx location and both site
containers in place. The two relay protocols cannot share pairings. Enroll
clients on the new network using the
[owner-approved flow](../../packages/transport/README.md#enroll-and-revoke).
Neither the image nor the deployment job needs device profiles, room tokens
or a GitHub secret. The v1 router accepts public connections and verifies
control of routing keys. Membership checks happen on the clients.

## Production runner

1. Keep the existing Linux x64 runner in group `relay-production`, with labels
   `self-hosted`, `linux`, `x64`, `inf-relay`. **Before enabling the socket**,
   restrict that group to repository `inf-codes/inf` and selected workflows.
   Keep `inf-codes/inf/.github/workflows/relay.yml@refs/heads/main` for Relay.
   If the group also runs [Sites](../sites/README.md), add
   `inf-codes/inf/.github/workflows/sites.yml@refs/heads/main` separately.
   Never allow arbitrary refs or pull request workflows on this host.
2. Protect `main` and restrict the `relay-production` environment to that
   branch. Require review of workflow, Dockerfile and deployment changes.
   Keep the separate `sites-production` environment and socket.
3. Use the existing unprivileged `inf-runner` user and group. The runner needs
   Python 3 and access to the deployment sockets. Keep it outside Docker and
   sudo groups. [runner.conf](host/runner.conf) is the systemd hardening
   drop-in for a runner installed in `/home/inf-runner/actions-runner`.
   Check its writable path against the installed unit before applying it.

The [Relay workflow](../../.github/workflows/relay.yml) runs PR verification on
separate build machines. It runs both Rust test suites, release tests, a
local image build and a Compose health check. Only relay, transport, deployment
and relevant Cargo changes trigger automatic releases from `main`. Relay runs
independently of website builds and tests. On qualifying pushes to main
or a manual run from main, the production job sends
one 40-character SHA to the local socket. It has no checkout, artifacts,
Docker access or token permissions. The host independently fetches public
main and rejects a commit outside its history or superseded relay inputs.
It compares local release files to that commit, builds from a limited
Git archive, and rechecks main before activation.

## One-time host installation

Use a Linux x64 host with systemd, Python 3.11+, Git, CA certificates, Docker
Engine 25+ with BuildKit and Compose v2.20.2+, and the existing nginx TLS
virtual host for `relay.inf.codes`. Confirm that port 7766 and the new project
name are unused. Docker host networking shares the host network namespace.
Only the loopback address should listen on 7766.

Run the following as a host administrator from a **reviewed** copy of
`deployment/relay`. The directory and bare repository belong to root.
Use a new directory on first installation. Keep earlier reviewed files
available when installing future revisions.

```sh
base=/opt/inf-codes/relay-v1
install -d -m 0700 "$base" "$base/host"
git init --bare "$base/source.git"
install -m 0600 Dockerfile Dockerfile.dockerignore compose.yaml "$base/"
install -m 0600 host/deploy.py host/probe.py "$base/host/"
install -m 0644 host/inf-relay-v1-deploy.socket host/inf-relay-v1-deploy@.service /etc/systemd/system/
install -m 0644 nginx/relay-v1-zones.conf /etc/nginx/conf.d/inf-relay-v1-zones.conf
install -m 0644 nginx/relay-v1.conf /etc/nginx/snippets/inf-relay-v1.conf
```

Ensure nginx loads the zones file **once** at `http` scope. Inside the
existing HTTPS `server` for `relay.inf.codes`, add only this include alongside
the current `/v1/state` location. Retain all other server blocks.

```nginx
include /etc/nginx/snippets/inf-relay-v1.conf;
```

The snippet rejects queries, aliases and non-upgrade requests. It uses
separate per-address rate and connection limits. Confirm that the TLS
listener accepts connections on loopback with SNI for this hostname.

```sh
nginx -t && systemctl reload nginx
systemctl daemon-reload
systemctl enable --now inf-relay-v1-deploy.socket
systemctl status inf-relay-v1-deploy.socket
```

## Rollout and operation

1. Select **Actions → Relay → Run workflow** and choose `main`. The workflow
   has no target selector and deploys only the relay. An initial push
   before host provisioning can fail safely. Retry after installation.
2. The service verifies the running container, then makes an HTTPS upgrade
   over loopback with normal certificate and hostname validation. Both the
   local CI probe and the TLS probe require a valid WebSocket accept header
   and a 32-byte binary challenge. Neither creates a device or joins a network.
3. Check both endpoints separately. Confirm older clients still work on
   `/v1/state`. Pair two test devices on `/v1` and verify a round trip before
   switching other devices. The host probe does not test external DNS or
   ingress from the internet.

```sh
cd /opt/inf-codes/relay-v1
python3 -I host/probe.py --loopback
python3 -I host/probe.py
docker ps --filter label=com.docker.compose.project=inf-relay-v1
journalctl -u 'inf-relay-v1-deploy@*' -n 100
```

Failures before activation leave the running container untouched. If startup
or TLS verification fails, the host reactivates the previous local image and
checks it again. A failed first activation stops only the new v1 service.
Keep previous images on the host. For a manual rollback, use the previous
verified image SHA below after confirming it belongs to this project. A
subsequent automatic release still follows main, so also correct main.

```sh
cd /opt/inf-codes/relay-v1
export RELAY_TAG='<previous verified 40-character SHA>'
docker image inspect "inf-relay-v1:$RELAY_TAG"
docker compose -p inf-relay-v1 -f compose.yaml --env-file /dev/null up --detach --no-build --wait --wait-timeout 45 relay
python3 -I host/probe.py
```

When the Dockerfile, ignore list, Compose file, deploy handler or probe
changes, install their reviewed versions before dispatching that release.
Apply unit and proxy configuration changes separately with administrator
review and the checks above. The deployment socket never edits nginx,
systemd, the legacy installation or the sites deployment.
