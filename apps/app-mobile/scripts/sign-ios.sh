#!/bin/bash
# Run on a fresh signing runner. Do not run project build phases with these secrets.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}" "${APPLE_TEAM_ID:?}" "${IOS_CERTIFICATE:?}" "${IOS_CERTIFICATE_PASSWORD:?}"
: "${IOS_PROFILE:?}" "${INF_RELEASE_VERSION:?}" "${INF_IOS_BUILD_NUMBER:?}"
[[ "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ && "$IOS_CERTIFICATE_PASSWORD" =~ ^[0-9a-f]{64}$ ]]
archive="$RUNNER_TEMP/infcodes.xcarchive"
app="$archive/Products/Applications/infcodes.app"
bundle=codes.inf.mobile
verify_version() {
  test "$(plutil -extract CFBundleIdentifier raw "$1/Info.plist")" = "$bundle"
  test "$(plutil -extract CFBundleShortVersionString raw "$1/Info.plist")" = "$INF_RELEASE_VERSION"
  test "$(plutil -extract CFBundleVersion raw "$1/Info.plist")" = "$INF_IOS_BUILD_NUMBER"
  local sdk
  sdk=$(plutil -extract DTSDKName raw "$1/Info.plist")
  [[ "$sdk" =~ ^iphoneos[0-9]+([.][0-9]+)*$ ]]
  test "$(printf '%s\n' 27.2 "${sdk#iphoneos}" | sort -V | head -1)" = 27.2
  strings "$1/infcodes" | grep -Fx 'verticalBarEdge'
  xcrun lipo "$1/infcodes" -verify_arch arm64
  test -s "$1/main.jsbundle"
}
verify_version "$app"
work=$(mktemp -d "$RUNNER_TEMP/ios-sign.XXXXXXXX")
cd "$work"
printf '%s' "$IOS_PROFILE" | base64 --decode > distribution.mobileprovision
printf '%s' "$IOS_CERTIFICATE" | base64 --decode > distribution.p12
unset IOS_PROFILE IOS_CERTIFICATE
security cms -D -i distribution.mobileprovision > profile.plist
uuid=$(plutil -extract UUID raw profile.plist)
[[ "$uuid" =~ ^[0-9a-fA-F-]{36}$ ]]
test "$(plutil -extract Entitlements.application-identifier raw profile.plist)" = "$APPLE_TEAM_ID.$bundle"
test "$(plutil -extract Entitlements.get-task-allow raw profile.plist)" = false
test "$(plutil -extract Entitlements.beta-reports-active raw profile.plist)" = true
if [[ -n "${EXPO_PROJECT_ID:-}" ]]; then
  test "$(plutil -extract Entitlements.aps-environment raw profile.plist)" = production
fi
identity=$(plutil -extract DeveloperCertificates.0 raw profile.plist | base64 --decode | shasum -a 1 | awk '{print toupper($1)}')
profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$profiles"
if [[ ! -e "$profiles/$uuid.mobileprovision" ]]; then
  cp -n distribution.mobileprovision "$profiles/$uuid.mobileprovision"
fi
cmp distribution.mobileprovision "$profiles/$uuid.mobileprovision"

curl -fsS --retry 3 https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer -o issuer.cer
echo 'dcf21878c77f4198e4b4614f03d696d89c66c66008d4244e1b99161aac91601f  issuer.cer' | shasum -a 256 -c -
password=$(openssl rand -hex 32)
keychain="$work/signing.keychain-db"
original=()
while IFS= read -r path; do
  original+=("$path")
done < <(security list-keychains -d user | sed -E 's/^[ ]*"//;s/"$//')
test "${#original[@]}" -gt 0
trap 'security list-keychains -d user -s "${original[@]}"; security lock-keychain "$keychain"' EXIT
security -i >/dev/null 2>&1 <<KEYCHAIN
create-keychain -p $password "$keychain"
set-keychain-settings -lut 3600 "$keychain"
unlock-keychain -p $password "$keychain"
import issuer.cer -t cert -f x509 -k "$keychain"
import distribution.p12 -x -P $IOS_CERTIFICATE_PASSWORD -T /usr/bin/codesign -t cert -f pkcs12 -k "$keychain"
set-key-partition-list -S apple-tool:,apple:,codesign: -s -k $password "$keychain"
KEYCHAIN
unset IOS_CERTIFICATE_PASSWORD password
security find-identity -v -p codesigning "$keychain" | grep -F "$identity" | grep -q '"Apple Distribution:'
security list-keychains -d user -s "$keychain" "${original[@]}"

plutil -create xml1 options.plist
plutil -insert method -string app-store-connect options.plist
plutil -insert signingStyle -string manual options.plist
plutil -insert teamID -string "$APPLE_TEAM_ID" options.plist
plutil -insert signingCertificate -string "$identity" options.plist
plutil -insert provisioningProfiles -dictionary options.plist
plutil -insert 'provisioningProfiles.codes\.inf\.mobile' -string "$uuid" options.plist
plutil -insert manageAppVersionAndBuildNumber -bool NO options.plist
xcodebuild -exportArchive -archivePath "$archive" -exportPath export -exportOptionsPlist options.plist
ditto -x -k export/infcodes.ipa unpacked
signed=unpacked/Payload/infcodes.app
verify_version "$signed"
codesign --verify --deep --strict -R="anchor apple generic and certificate leaf = H\"$identity\"" "$signed"
codesign --display --entitlements - --xml "$signed" > entitlements.plist
test "$(plutil -extract application-identifier raw entitlements.plist)" = "$APPLE_TEAM_ID.$bundle"
test "$(plutil -extract get-task-allow raw entitlements.plist)" = false
test "$(plutil -extract beta-reports-active raw entitlements.plist)" = true
if [[ -n "${EXPO_PROJECT_ID:-}" ]]; then
  test "$(plutil -extract aps-environment raw entitlements.plist)" = production
fi
cmp "$app/main.jsbundle" "$signed/main.jsbundle"
cp export/infcodes.ipa "$RUNNER_TEMP/infcodes.ipa"
