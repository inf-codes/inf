#!/bin/bash
# Sourced by the signing job and its credential-free fixture test.

require_entitlement() {
  local plist="$1" key="$2" expected="$3" actual
  if ! actual=$(plutil -extract "$key" raw "$plist" 2>/dev/null) || [[ "$actual" != "$expected" ]]; then
    echo "Missing or unexpected $key in ${plist##*/}" >&2
    return 1
  fi
}

require_testflight_entitlements() {
  local plist="$1" prefix="$2" application="$3"
  require_entitlement "$plist" "${prefix}application-identifier" "$application" &&
    require_entitlement "$plist" "${prefix}get-task-allow" false &&
    require_entitlement "$plist" "${prefix}beta-reports-active" true || return 1
  if [[ -n "${EXPO_PROJECT_ID:-}" ]]; then
    require_entitlement "$plist" "${prefix}aps-environment" production
  fi
}

# Verify the native archive and export job refer to the same Expo project.
# An unsigned archive has no APNs entitlement for Xcode to carry into export.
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
  plutil -create xml1 "$work/push.plist"
  plutil -insert aps-environment -string production "$work/push.plist"
}
