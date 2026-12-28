#!/bin/bash
# Works on a fresh macOS runner. Only the release job receives the signing key.
set -euo pipefail

: "${RUNNER_TEMP:?}" "${VERSION:?}" "${SIGNING_KEYCHAIN:?}" "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_TEAM_ID:?}"
: "${NOTARY_PROFILE:?}"
notary_auth=(--keychain-profile "$NOTARY_PROFILE")
if [[ -n "${NOTARY_KEYCHAIN:-}" ]]; then
  notary_auth+=(--keychain "$NOTARY_KEYCHAIN")
fi
[[ "$APPLE_SIGNING_IDENTITY" =~ ^[A-F0-9]{40}$ && "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
work=$(mktemp -d "$RUNNER_TEMP/sign.XXXXXXXX")
image="$work/image"
out="$RUNNER_TEMP/packages"
app="$image/inf.codes.app"
provider="$app/Contents/MacOS/inf-codes-provider"
speech="$app/Contents/MacOS/inf-codes-tinyasr"
speech_version=$(cat plugins/voice/engine/version.txt)
dmg="$out/inf.codes_${VERSION}_aarch64.dmg"
archive="$out/inf.codes.app.tar.gz"
entitlements="$(dirname "$0")/src-tauri/ProviderEntitlements.plist"
mkdir "$image" "$out" "$work/mount" "$work/update"
tar -xzf "$RUNNER_TEMP/desktop-input.tar.gz" -C "$image"

test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = codes.inf.desktop
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$VERSION"
codesign --verify --deep --strict "$app"
xcrun lipo "$app/Contents/MacOS/inf-codes-desktop" -verify_arch arm64
xcrun lipo "$provider" -verify_arch arm64
xcrun lipo "$speech" -verify_arch arm64

sign() {
  codesign --force --timestamp --keychain "$SIGNING_KEYCHAIN" --sign "$APPLE_SIGNING_IDENTITY" "$@"
}

verify_signature() {
  local details
  codesign --verify --strict -R="anchor apple generic and certificate leaf = H\"$APPLE_SIGNING_IDENTITY\"" "$1"
  details=$(codesign --display --verbose=4 "$1" 2>&1)
  grep -q '^Timestamp=' <<< "$details"
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$details"
  if [[ "$1" != *.dmg ]]; then
    grep -Eq '^CodeDirectory .*flags=.*\(.*runtime.*\)' <<< "$details"
  fi
}

notarize() {
  local receipt="$work/${1##*/}.json"
  xcrun notarytool submit "$1" "${notary_auth[@]}" --wait --timeout 40m \
    --output-format json > "$receipt"
  jq '{id, status}' "$receipt"
  if ! jq -e '.status == "Accepted"' "$receipt" > /dev/null; then
    xcrun notarytool log "$(jq -er .id "$receipt")" "${notary_auth[@]}" | jq .issues
    exit 1
  fi
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}

# Sign inside out. Validate the worker with hardened runtime before submitting.
sign --options runtime --entitlements "$entitlements" --identifier codes.inf.provider "$provider"
sign --options runtime --identifier codes.inf.tinyasr "$speech"
sign --options runtime --entitlements "$entitlements" "$app"
verify_signature "$provider"
verify_signature "$speech"
verify_signature "$app"
codesign --verify --strict --deep "$app"
test -n "$(plutil -extract NSMicrophoneUsageDescription raw "$app/Contents/Info.plist")"
test "$(codesign --display --entitlements - --xml "$app" | plutil -extract 'com\.apple\.security\.device\.audio-input' raw -)" = true
test "$(codesign --display --entitlements - --xml "$provider" | plutil -extract 'com\.apple\.security\.cs\.allow-jit' raw -)" = true
"$provider" --self-check
test "$("$speech" --version)" = "$speech_version"
ditto -c -k --keepParent "$app" "$work/app.zip"
notarize "$work/app.zip" "$app"

# Both distribution paths contain the same stapled application.
ln -s /Applications "$image/Applications"
hdiutil create -quiet -volname inf.codes -fs HFS+ -format UDZO -srcfolder "$image" "$dmg"
sign "$dmg"
verify_signature "$dmg"
notarize "$dmg" "$dmg"
hdiutil verify -quiet "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"

hdiutil attach -nobrowse -readonly -mountpoint "$work/mount" "$dmg"
trap 'hdiutil detach "$work/mount"' EXIT
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$work/mount" inf.codes.app
tar -xzf "$archive" -C "$work/update"
for package in "$work/mount/inf.codes.app" "$work/update/inf.codes.app"; do
  codesign --verify --deep --strict "$package"
  xcrun stapler validate "$package"
  spctl --assess --type execute "$package"
  "$package/Contents/MacOS/inf-codes-provider" --self-check
  test "$("$package/Contents/MacOS/inf-codes-tinyasr" --version)" = "$speech_version"
  test -s "$package/Contents/Resources/licenses/tinyasr.txt"
  test -s "$package/Contents/Resources/licenses/tinyasr-source.tar.gz"
done
