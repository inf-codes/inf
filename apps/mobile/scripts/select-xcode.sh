#!/bin/bash
# Probe every stable installation, including the default app and aliases.
# Only compilation needs the Duo SDK. Export signs the already compiled archive.
set -euo pipefail

minimum=27.2
if [[ ${1:-} == --export ]]; then
  minimum=27.0
fi
chosen=
best=
for app in /Applications/Xcode*.app; do
  [[ -d "$app/Contents/Developer" ]] || continue
  resolved=$(cd -P "$app" && pwd)
  [[ ${resolved##*/} =~ ^Xcode([_[:space:]-]?[0-9]+([.][0-9]+)*)?[.]app$ ]] || continue
  candidate="$resolved/Contents/Developer"
  version=$(DEVELOPER_DIR="$candidate" xcodebuild -version 2>/dev/null | awk '/^Xcode / {print $2}') || continue
  sdk=$(DEVELOPER_DIR="$candidate" xcrun --sdk iphoneos --show-sdk-version 2>/dev/null) || continue
  [[ "$version" =~ ^[0-9]+([.][0-9]+)*$ && "$sdk" =~ ^[0-9]+([.][0-9]+)*$ ]] || continue
  echo "Found Xcode $version with iOS SDK $sdk ($resolved)"
  [[ "$(printf '%s\n' "$minimum" "$sdk" | sort -V | head -1)" == "$minimum" ]] || continue
  if [[ -z "$chosen" || "$(printf '%s\n' "$best" "$version" | sort -V | tail -1)" == "$version" ]]; then
    best=$version
    chosen=$candidate
  fi
done

if [[ -z "$chosen" ]]; then
  echo "A stable Xcode with iOS SDK $minimum or newer is required" >&2
  exit 1
fi

export DEVELOPER_DIR="$chosen"
echo "Selected $chosen"
xcodebuild -version
echo "iOS SDK $(xcrun --sdk iphoneos --show-sdk-version)"
if [[ -n ${GITHUB_ENV:-} && ${1:-} != --probe ]]; then
  echo "DEVELOPER_DIR=$DEVELOPER_DIR" >> "$GITHUB_ENV"
fi
