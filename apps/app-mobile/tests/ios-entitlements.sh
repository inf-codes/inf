#!/bin/bash
# Run on macOS with Xcode. No profiles, keys or Apple account required.
set -euo pipefail
source "$(dirname "$0")/../scripts/ios-entitlements.sh"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ios-entitlements.XXXXXXXX")
app="$work/Fixture.app"
config="$app/EXConstants.bundle/app.config"
mkdir -p "$app/EXConstants.bundle"
printf 'int main(void) { return 0; }\n' | xcrun --sdk iphoneos clang -arch arm64 \
  -miphoneos-version-min=16.4 -x c - -o "$app/Fixture"
plutil -create xml1 "$app/Info.plist"
plutil -insert CFBundleExecutable -string Fixture "$app/Info.plist"
plutil -insert CFBundleIdentifier -string com.example.fixture "$app/Info.plist"
plutil -insert CFBundlePackageType -string APPL "$app/Info.plist"

printf '{}\n' > "$config"
EXPO_PROJECT_ID= prepare_ios_push "$app" "$work"
test ! -e "$work/push.plist"

export EXPO_PROJECT_ID=11111111-2222-4333-8444-555555555555
if prepare_ios_push "$app" "$work" 2>"$work/error"; then exit 1; fi
grep -q 'Expo project' "$work/error"
printf '{"extra":{"eas":{"projectId":"%s"}}}\n' "$EXPO_PROJECT_ID" > "$config"
if prepare_ios_push "$app" "$work" 2>"$work/error"; then exit 1; fi
grep -q 'remote-notification' "$work/error"

plutil -insert UIBackgroundModes -json '["fetch","remote-notification"]' "$app/Info.plist"
prepare_ios_push "$app" "$work"
codesign --verify --strict "$app"
codesign --display --entitlements - --xml "$app" > "$work/signed.plist"
require_entitlement "$work/signed.plist" aps-environment production
if require_entitlement "$work/signed.plist" aps-environment development 2>/dev/null; then exit 1; fi
if require_entitlement "$work/signed.plist" get-task-allow true 2>/dev/null; then exit 1; fi
echo "Verified iOS push preparation and rejection of missing or mismatched entitlements"
