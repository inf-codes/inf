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
    require_entitlement "$plist" "${prefix}beta-reports-active" true
}
