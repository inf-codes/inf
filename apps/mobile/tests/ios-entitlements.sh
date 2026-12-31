#!/bin/bash
# Verify profile and signed app checks without an account or credentials.
set -euo pipefail
source "$(dirname "$0")/../scripts/ios-entitlements.sh"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ios-entitlements.XXXXXXXX")
application=TESTTEAM01.codes.inf.mobile
for prefix in "Entitlements." ""; do
  plist="$work/${prefix}fixture.plist"
  plutil -create xml1 "$plist"
  if [[ -n "$prefix" ]]; then plutil -insert Entitlements -dictionary "$plist"; fi
  plutil -insert "${prefix}application-identifier" -string "$application" "$plist"
  plutil -insert "${prefix}get-task-allow" -bool NO "$plist"
  if require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
  plutil -insert "${prefix}beta-reports-active" -bool YES "$plist"
  require_testflight_entitlements "$plist" "$prefix" "$application"
  if require_testflight_entitlements "$plist" "$prefix" "OTHER.codes.inf.mobile" 2>/dev/null; then exit 1; fi
  plutil -replace "${prefix}get-task-allow" -bool YES "$plist"
  if require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
done
echo "Verified TestFlight profile and app entitlements"
