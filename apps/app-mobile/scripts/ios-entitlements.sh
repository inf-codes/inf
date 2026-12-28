#!/bin/bash
# Sourced by the signing job and its credential-free fixture test.

require_entitlement() {
  local plist="$1" key="$2" expected="$3" actual
  if ! actual=$(plutil -extract "$key" raw "$plist" 2>/dev/null) || [[ "$actual" != "$expected" ]]; then
    echo "Missing or unexpected $key in ${plist##*/}" >&2
    return 1
  fi
}

prepare_ios_push() {
  local app="$1" work="$2" project
  project=$(plutil -extract extra.eas.projectId raw "$app/EXConstants.bundle/app.config" 2>/dev/null) || project=
  if [[ "$project" != "${EXPO_PROJECT_ID:-}" ]]; then
    echo "The archive and signing job disagree on the Expo project" >&2
    return 1
  fi
  [[ -n "$project" ]] || return 0
  if ! plutil -extract UIBackgroundModes json -o - "$app/Info.plist" | grep -F '"remote-notification"' >/dev/null; then
    echo "The push-enabled archive lacks the remote-notification background mode" >&2
    return 1
  fi

  # CODE_SIGNING_ALLOWED=NO leaves no signed capability for exportArchive
  # to carry over. Request only APNs here. Xcode signs for distribution.
  plutil -create xml1 "$work/push.plist"
  plutil -insert aps-environment -string production "$work/push.plist"
  codesign --force --sign - --generate-entitlement-der --entitlements "$work/push.plist" "$app"
  codesign --display --entitlements - --xml "$app" > "$work/prepared.plist"
  require_entitlement "$work/prepared.plist" aps-environment production
}
