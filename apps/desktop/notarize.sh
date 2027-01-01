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
dmg="$out/inf.codes_${VERSION}_aarch64.dmg"
archive="$out/inf.codes.app.tar.gz"
mkdir "$image" "$out" "$work/mount" "$work/update"
tar -xzf "$RUNNER_TEMP/desktop-input.tar.gz" -C "$image"

verify_app() {
  local bundle="$1"
  test "$(plutil -extract CFBundleName raw "$bundle/Contents/Info.plist")" = inf.codes
  test "$(plutil -extract CFBundleDisplayName raw "$bundle/Contents/Info.plist")" = inf.codes
  test "$(plutil -extract CFBundleIconFile raw "$bundle/Contents/Info.plist")" = icon.icns
  cmp apps/desktop/src-tauri/icons/icon.icns "$bundle/Contents/Resources/icon.icns"
  test "$(plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist")" = codes.inf.ade
  test "$(plutil -extract CFBundleShortVersionString raw "$bundle/Contents/Info.plist")" = "$VERSION"
  test "$(plutil -extract CFBundleExecutable raw "$bundle/Contents/Info.plist")" = inf-desktop
  codesign --verify --deep --strict "$bundle"
  xcrun lipo "$bundle/Contents/MacOS/inf-desktop" -verify_arch arm64
  test -x "$bundle/Contents/MacOS/inf-voice"
  test -s "$bundle/Contents/Resources/plugins.json"
  jq -e 'any(.[]; .manifest.id == "inf.conversation")' "$bundle/Contents/Resources/plugins.json" > /dev/null
  test -d "$bundle/Contents/Resources/catalog"
}
verify_app "$app"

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
  # A ticket can lag behind Accepted. Retry CloudKit lookup failures only.
  local delay status
  for delay in 0 10 30 60; do
    sleep "$delay"
    if xcrun stapler staple "$2"; then
      break
    else
      status=$?
      if [[ "$status" != 68 || "$delay" == 60 ]]; then
        return "$status"
      fi
    fi
  done
  xcrun stapler validate "$2"
}

# Core and its QuickJS worker are part of the same executable.
voice="$app/Contents/MacOS/inf-voice"
sign --options runtime --identifier codes.inf.voice --entitlements apps/desktop/src-tauri/VoiceEntitlements.plist "$voice"
sign --options runtime --entitlements apps/desktop/src-tauri/Entitlements.plist "$app"
verify_signature "$voice"
test "$("$voice" --self-check)" = inf-voice-v1
test "$(plutil -extract NSMicrophoneUsageDescription raw "$app/Contents/Info.plist")" != ""
verify_signature "$app"
verify_app "$app"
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
  verify_app "$package"
  verify_signature "$package"
  xcrun stapler validate "$package"
  spctl --assess --type execute "$package"
done
