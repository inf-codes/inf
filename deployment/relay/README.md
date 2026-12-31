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

Provision v1 alongside the legacy service if present. Retire the old relay
only after a successful v1 rollout. Both site containers and credentials stay
in place. The two relay protocols cannot share pairings. Enroll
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

Use a reviewed, administrator-controlled checkout of the revision to release.
Work outside the Actions runner checkout. Wait for any ongoing deployments
to finish and pause dispatches while updating the host. Run this command
from the repository root on the server.

```sh
sudo /usr/bin/python3 -I deployment/relay/host/install.py
```

Append `--check` for preflight only. To select a specific **active** nginx file
add `--vhost /etc/nginx/sites-available/relay.inf.codes`. The installer uses
`nginx -T` to discover the files loaded from `/etc/nginx`. It expects a single
server block with `server_name relay.inf.codes;` and explicit `listen 443 ssl;`
or equivalent address listeners. Keep HTTP redirects and other domains in
separate blocks. If the matching vhost is ambiguous, has an existing unmanaged
`/v1` location, or uses a non-standard layout, inspect the configuration before
repeating the command. Do not put an active vhost in an unprivileged directory.

[install.py](host/install.py) checks the runner account, Compose configuration,
relay container identity and available port on a new install. It initializes
a private bare Git repository when missing, copies the reviewed host files,
installs both systemd units and enables the socket. It verifies the active
socket belongs to `root:inf-runner` with mode `0660`. The installer does not
register a runner, change group memberships, install runner overrides or
request a deployment. Re-run the same command after reviewing host changes.

Nginx must load `/etc/nginx/conf.d/*.conf` once at `http` scope. The installer
adds the zones file there and the following include inside the existing
Relay TLS server. It keeps other locations, vhosts and certificate paths.

```nginx
include /etc/nginx/snippets/inf-relay-v1.conf;
```

It validates changes with `nginx -t`, checks that both files were loaded
and reloads nginx. On a failed check or reload it restores the prior files.
The installer prints backup paths under private `.inf-relay-<id>` directories
beside each changed file. Retain backups for manual recovery. The snippet
rejects queries, aliases and non-upgrade requests. The TLS listener must
accept loopback connections with SNI for this hostname.

## Rollout and operation

1. Select **Actions → Relay → Run workflow** and choose `main`. The workflow
   has no target selector and deploys only the relay. An initial push
   before host provisioning can fail safely. Retry after installation.
2. The service verifies the running container, then makes an HTTPS upgrade
   over loopback with normal certificate and hostname validation. Both the
   local CI probe and the TLS probe require a valid WebSocket accept header
   and a 32-byte binary challenge. Neither creates a device or joins a network.
3. Pair two test devices on `/v1` and verify a round trip before retiring the
   old endpoint. The host probe does not test external DNS or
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

## Retire the legacy relay

Only after a healthy v1 release, run this optional command from the same
reviewed checkout. Append `--check` to preview. The legacy service is optional.

```sh
sudo /usr/bin/python3 -I deployment/relay/host/install.py --retire-legacy
```

This checks the new TLS WebSocket challenge, retires only an exact
`location = /v1/state` forwarding to `http://127.0.0.1:8787` and checks v1
again. Then it disables the old `inf-relay-deploy.socket` if installed and
stops only the unique `inf-codes` Compose service `relay` with a verified
`inf-codes-relay:<SHA>` image. It preserves the old container, images, files,
credentials, Git data and site services. To restore legacy service, start
that container by its recorded ID, restore the original location from the
printed backup, validate and reload nginx, and re-enable the old socket
only if needed.

The deployment socket never edits nginx, systemd, the legacy installation
or the sites deployment. Run offline installer tests with
`python3 -B deployment/relay/host/install_test.py -b`.
