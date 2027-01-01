#!/bin/bash
set -euo pipefail
umask 077
exec 3>&1 1>&2

# The only runner input is a full Git commit ID.
IFS= read -rt 10 -n 41 revision
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || exit 1
export GIT_DIR="$PWD/source.git"
git fetch --quiet --no-tags https://github.com/inf-codes/inf.git refs/heads/main
git merge-base --is-ancestor "$revision" FETCH_HEAD
git diff --quiet "$revision" FETCH_HEAD -- .github/workflows/sites.yml deployment/sites \
  apps/web apps/docs packages/ui packages/tsconfig package.json bun.lock \
  plugins-marketplace/marketplace.json ':(glob)plugins-marketplace/official/*.json' \
  ':(exclude,glob)deployment/sites/**/*.md' || {
  echo "A newer site revision is already on main"
  exit 1
}
for file in compose.yaml Dockerfile Dockerfile.dockerignore host/build.sh host/deploy.sh; do
  git show "$revision:deployment/sites/$file" | cmp -s - "$file" || {
    echo "Install the reviewed $file on the host first"
    exit 1
  }
done

previous=
if [[ -f .env ]]; then
  stored=$(<.env)
  [[ "$stored" =~ ^SITES_TAG=([0-9a-f]{40})$ ]]
  previous=${BASH_REMATCH[1]}
fi

./host/build.sh "$revision"
unset GIT_DIR

activate() {
  SITES_TAG="$1" docker compose up --detach --no-build --wait --wait-timeout 60
}

probe() {
  local path
  for path in 3100/ 3100/en 3101/ 3101/en/mobile; do
    [[ $(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$path") == 200 ]] || return 1
  done
  curl -fsS --max-time 8 'http://127.0.0.1:3101/api/search?query=Codex&locale=en' |
    jq -e 'any(.[]; .url | startswith("/en/"))' >/dev/null
}

rollback() {
  if [[ -n "$previous" ]]; then
    echo "Restoring sites at $previous"
    activate "$previous"
    probe
  else
    echo "No previous revision available, stopping the failed deployment"
    SITES_TAG="$revision" docker compose stop
  fi
}

trap rollback EXIT
activate "$revision"
probe
printf 'SITES_TAG=%s\n' "$revision" > .env.next
mv .env.next .env
trap - EXIT
printf 'ready %s\n' "$revision" >&3
