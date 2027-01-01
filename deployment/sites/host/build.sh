#!/bin/bash
set -euo pipefail

revision=${1:?git revision required}
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
for app in web docs; do
  git archive "$revision" package.json bun.lock packages/ui packages/tsconfig \
    plugins-marketplace/marketplace.json ':(glob)plugins-marketplace/official/*.json' \
    apps/web apps/docs deployment/sites/Dockerfile deployment/sites/Dockerfile.dockerignore |
    docker build --file deployment/sites/Dockerfile --build-arg "APP=$app" \
      --label "org.opencontainers.image.revision=$revision" --tag "inf-codes-$app:$revision" -
done
