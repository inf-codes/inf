#!/bin/bash
set -euo pipefail
umask 077

# The runner can request a release, never supply shell commands, paths or Docker flags.
exec 3>&1 1>&2
IFS= read -rt 10 -n 41 revision
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || exit 1
IFS= read -rt 10 -n 65537 rooms
(( ${#rooms} <= 65536 )) || exit 1
jq -es '
  length == 1 and (.[0] |
    type == "array" and
    all(.[]; type == "object" and keys == ["left", "right"]) and
    ([.[] | .left, .right] |
      all(.[]; type == "string" and test("^[a-fA-F0-9]{64}\\z")) and
      length == (map(ascii_downcase) | unique | length)))
' <<<"$rooms" >/dev/null 2>&1 || { echo "Invalid relay configuration"; exit 1; }

# Only the administrator installs the Compose file, units and this script.
# Build from public main independently of the runner's writable workspace.
export GIT_DIR="$PWD/source.git"
git fetch --quiet --no-tags https://github.com/inf-codes/inf.git refs/heads/main
git merge-base --is-ancestor "$revision" FETCH_HEAD
git diff --quiet "$revision" FETCH_HEAD -- .github/workflows/relay.yml deployment/relay \
  apps/relay packages/relay/protocol Cargo.lock ':(glob)**/Cargo.toml' ':(exclude,glob)**/*.md' || {
  echo "A newer relay revision is already on main"
  exit 1
}
git show "$revision:deployment/relay/compose.yaml" | cmp -s - compose.yaml || {
  echo "Install the reviewed Compose changes on the host first"
  exit 1
}

git archive "$revision" | docker build --file deployment/relay/Dockerfile \
  --label "org.opencontainers.image.revision=$revision" --tag "inf-codes-relay:$revision" -
unset GIT_DIR

config=/etc/inf-codes/relay/relay.json
previous_tag=$(<.env)
previous_rooms=$(<"$config")
[[ "$previous_tag" =~ ^RELAY_TAG=[0-9a-f]{40}$ && -n "$previous_rooms" ]]

activate() {
  printf '%s\n' "$1" > .env.next
  printf '%s\n' "$2" > "$config.next"
  chown root:10001 "$config.next"
  chmod 0440 "$config.next"
  mv -f "$config.next" "$config"
  mv -f .env.next .env
  docker compose up --detach --no-build --force-recreate --wait --wait-timeout 45 relay
}

probe() {
  local status
  status=$(curl --silent --show-error --max-time 8 --http1.1 \
    --resolve relay.inf.codes:443:127.0.0.1 https://relay.inf.codes/v1/state \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -o /dev/null -w '%{http_code}')
  [[ "$status" == 401 ]]
}

rollback() {
  echo "Relay failed its health check, restoring the previous release"
  activate "$previous_tag" "$previous_rooms"
  probe
}

trap rollback EXIT
activate "RELAY_TAG=$revision" "$rooms"
probe
trap - EXIT
printf 'ready %s\n' "$revision" >&3
