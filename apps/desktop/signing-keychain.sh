#!/bin/bash
# Called only on a fresh GitHub-hosted runner in the tag-restricted environment.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}" "${NOTARY_PROFILE:?}" "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}"
: "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_ID:?}" "${APPLE_PASSWORD:?}" "${APPLE_TEAM_ID:?}"
cd "$RUNNER_TEMP"

curl --fail --silent --show-error --retry 3 https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer -o issuer.cer
echo 'f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a  issuer.cer' | shasum -a 256 -c -
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > identity.p12
unset APPLE_CERTIFICATE

# Keep passwords off process command lines. Only accept a single safe token
# in security's input language. Check the imported identity independently.
[[ "$APPLE_CERTIFICATE_PASSWORD" =~ ^[a-zA-Z0-9+/=_.-]+$ ]]
[[ "$APPLE_SIGNING_IDENTITY" =~ ^[A-F0-9]{40}$ ]]
password=$(openssl rand -hex 32)
keychain="$RUNNER_TEMP/signing.keychain-db"
test ! -e "$keychain"
security -i > /dev/null 2>&1 <<KEYCHAIN
create-keychain -p $password "$keychain"
set-keychain-settings -lut 7200 "$keychain"
unlock-keychain -p $password "$keychain"
import issuer.cer -t cert -f x509 -k "$keychain"
import identity.p12 -x -P $APPLE_CERTIFICATE_PASSWORD -T /usr/bin/codesign -t cert -f pkcs12 -k "$keychain"
set-key-partition-list -S apple-tool:,apple:,codesign: -s -k $password "$keychain"
KEYCHAIN
unset APPLE_CERTIFICATE_PASSWORD password
security find-identity -v -p codesigning "$keychain" | grep -F "$APPLE_SIGNING_IDENTITY" | grep -q '"Developer ID Application:'

# codesign also consults the user's search list when passed --keychain.
# Keep the login keychain accessible on this disposable signing runner.
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security find-identity -v -p codesigning | grep -F "$APPLE_SIGNING_IDENTITY" | grep -q '"Developer ID Application:'

/usr/bin/expect <<'NOTARY'
log_user 0
set timeout 60
expect_before timeout {exit 1}
spawn -noecho xcrun notarytool store-credentials $env(NOTARY_PROFILE) --validate --keychain "$env(RUNNER_TEMP)/signing.keychain-db"
expect "API private key:"
send -- "\r"
expect "Developer Apple ID:"
send -- "$env(APPLE_ID)\r"
expect "App-specific password for *:"
send -- "$env(APPLE_PASSWORD)\r"
expect "Developer Team ID:"
send -- "$env(APPLE_TEAM_ID)\r"
expect eof
exit [lindex [wait] 3]
NOTARY
