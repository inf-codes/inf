#!/bin/bash
# Verify profile and signed app checks without an account or credentials.
set -euo pipefail
source "$(dirname "$0")/../scripts/ios-entitlements.sh"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ios-entitlements.XXXXXXXX")
application=TESTTEAM01.codes.inf.mobile
dummy_project=11111111-2222-4333-8444-555555555555
export EXPO_PROJECT_ID=
for prefix in "Entitlements." ""; do
  plist="$work/${prefix}fixture.plist"
  plutil -create xml1 "$plist"
  if [[ -n "$prefix" ]]; then plutil -insert Entitlements -dictionary "$plist"; fi
  plutil -insert "${prefix}application-identifier" -string "$application" "$plist"
  plutil -insert "${prefix}get-task-allow" -bool NO "$plist"
  if require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
  plutil -insert "${prefix}beta-reports-active" -bool YES "$plist"
  require_testflight_entitlements "$plist" "$prefix" "$application"
  if EXPO_PROJECT_ID="$dummy_project" require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
  plutil -insert "${prefix}aps-environment" -string development "$plist"
  if EXPO_PROJECT_ID="$dummy_project" require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
  plutil -replace "${prefix}aps-environment" -string production "$plist"
  EXPO_PROJECT_ID="$dummy_project" require_testflight_entitlements "$plist" "$prefix" "$application"
  if require_testflight_entitlements "$plist" "$prefix" "OTHER.codes.inf.mobile" 2>/dev/null; then exit 1; fi
  plutil -replace "${prefix}get-task-allow" -bool YES "$plist"
  if require_testflight_entitlements "$plist" "$prefix" "$application" 2>/dev/null; then exit 1; fi
done

app="$work/Fixture.app"
config="$app/EXConstants.bundle/app.config"
mkdir -p "$app/EXConstants.bundle"
plutil -create xml1 "$app/Info.plist"
printf '{}\n' > "$config"
prepare_ios_push "$app" "$work"
test ! -e "$work/push.plist"
export EXPO_PROJECT_ID="$dummy_project"
if prepare_ios_push "$app" "$work" 2>"$work/error"; then exit 1; fi
grep -q 'Expo project' "$work/error"
printf '{"extra":{"eas":{"projectId":"%s"}}}\n' "$dummy_project" > "$config"
if prepare_ios_push "$app" "$work" 2>"$work/error"; then exit 1; fi
grep -q 'remote-notification' "$work/error"
plutil -insert UIBackgroundModes -json '["fetch","remote-notification"]' "$app/Info.plist"
prepare_ios_push "$app" "$work"
require_entitlement "$work/push.plist" aps-environment production
echo "Verified TestFlight, Expo project and production APNs entitlements"
