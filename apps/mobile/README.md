# Mobile workbench

The Expo client embeds the same React distribution as the desktop app in a WebView. The local Expo module `InfRelay` owns the native transport and pairing state. Server methods execute on the selected computer. See [transport](../../packages/transport/README.md) and [relay](../relay/README.md).

## Remote plugins

Install an [unsigned folder plugin](../../packages/plugin-sdk/README.md#install-from-a-local-folder) on its desktop computer. The phone loads the active interface in an isolated worker, renders the approved pages and slots and sends plugin RPCs to that computer. Switching computers stops the old worker. The phone cannot open the desktop picker.

Select a computer in **Devices** and open **Plugins**. Install, update, disable and roll back releases on that computer. Required plugins stay on. A [combined release](../../packages/plugin-sdk/README.md#release-a-server-and-ui-together) has one card and one switch. The phone verifies the signed UI against its pinned publisher and runs that JavaScript in the WebView. Only the computer receives the server program and opens the plugin database.

An app build with this runtime is required once. Compatible signed plugin updates then appear in the open WebView. Keep the matching signed UI in the host catalog when its bundled version differs from the phone's. The phone follows the computer's active plugin version and checks again when the app returns to the foreground. Changes to the native bridge, embedded host APIs or pinned publisher still require a new app build.

Open **Settings → Chat suggestions** on two devices connected to the same computer. Saving a change updates the other open page. If the other page has unsaved edits, it keeps them visible and offers **Reload settings** to load the saved version. Each computer has its own Codex preferences.

## Building

From the repository root, install the locked workspace with Bun and run `bun run build:core` to generate the catalog and native transport. Use the command for your target.

- `bun run --cwd apps/mobile build:ios` builds the Rust library for a physical arm64 iPhone.
- `bun apps/mobile/native.ts sim` targets an arm64 iOS simulator. The device and simulator builds use the same local library path. Rebuild it when changing targets.
- `bun run --cwd apps/mobile build:android` uses cargo-ndk for arm64-v8a and x86_64. Install the Android NDK and the matching Rust targets first.

Each command also embeds the current frontend. Use `bun run --cwd apps/mobile build:ui` after a UI-only edit. The native module requires a native Expo build. An Expo JavaScript export alone does not compile or install the module.

After building the iOS library, generate the native project and install its pods.

```sh
cd apps/mobile
bun run expo prebuild --platform ios --no-clean --no-install --skip-dependency-update react-native,react
cd ios
pod install
```

In `infcodes.xcworkspace`, sign the `infcodes` scheme with the team for
`codes.inf.mobile`. Use the Release configuration for a standalone device build.
The new transport stores its own profile in Application Support. Pair again
when upgrading from the previous relay protocol.

## App updates

The phone reads its installed version locally through `updates.info`, even when the paired computer is offline. iOS shows the version and build from the app bundle. TestFlight or the App Store handles installation.

On a release APK, automatic checks run at launch and every six hours while the app is active. The phone reads `latest.json` from GitHub Releases and downloads new APKs automatically on unmetered connections. A metered download requires a tap for the displayed version. The native module checks the size, SHA-256 digest, package name, version and signing certificate before staging the APK. It verifies the file again before opening Android's installer. A permission prompt and an install request each require a separate tap.

The WebView receives an `inf:updates` event when the status changes. It can call `updates.action` to check, change the automatic setting, download, open permission settings or install a known version. The native module owns all URLs and paths. These operations stay on the phone.

## Release builds

Run `bun run --cwd apps/mobile <script>` from the repository root. Each script builds the plugin catalog, embeds the workbench, compiles the Rust transport and prepares the native project. Install dependencies with `bun install --frozen-lockfile` first.

| Script                | Output                                                     |
| --------------------- | ---------------------------------------------------------- |
| `release:ios:sim`     | Simulator application in `target/inf-ios-simulator`        |
| `release:ios`         | Unsigned device application in `target/inf-ios`            |
| `release:ios:archive` | Unsigned `target/infcodes.xcarchive` for the signing job   |
| `release:android`     | APK in `apps/mobile/android/app/build/outputs/apk/release` |

Set `INF_RELEASE_VERSION` to a stable version such as `1.4.0` for a tagged build and `INF_IOS_BUILD_NUMBER` for the iOS archive. Android maps the version to `major × 1,000,000 + minor × 1,000 + patch`. Only tagged APKs request permission to open the system installer. The Android release script uses the installed NDK in `ANDROID_NDK_HOME` and runs the APK verification tests before accepting the build. Distribution signing runs separately.

Run `bun test apps/mobile/updates.test.ts apps/mobile/bridge.test.ts` to exercise the update controller and the local bridge. On macOS, `bash apps/mobile/tests/ios-entitlements.sh` checks the signing rules with synthetic metadata.

## iPhone Duo

Install the pods with the iOS 27.2 SDK or newer to enable the system bar and fold guides. Older SDKs build with standard safe areas. The first update with these guides requires a new native app build.

On either display, the workbench places navigation in the free part of the system bar when UIKit offers it. With two panes open, an active fold temporarily takes precedence over the saved sidebar width. Opening the device flat restores that width. The keyboard resizes the existing WebView so the selected chat and draft survive display changes.

After `bun run build:core`, run `bun test ./packages/ui-runtime/tests/duo*.browser.ts` from the repository root with Chrome installed. The tests inject both bar positions, a fold and a reduced viewport into the embedded frontend. On the Duo simulator, also open **Devices**, partially fold the display, rotate it and switch to the cover display while editing a draft to check the native handoff.

## Push notifications

Set `EXPO_PROJECT_ID` to the Expo project UUID before the native build and configure its push credentials. Android also requires `EXPO_GOOGLE_SERVICES_FILE` pointing to the matching Google services JSON. Keep this file outside Git. Builds without a project ID leave remote notifications disabled. After installing a configured build, open **Settings → Push Notifications** to [register the phone and send a test alert](../../plugins/push-notifications/README.md).

Tagged releases use the GitHub Actions repository variable `EXPO_PROJECT_ID`. Use the same Expo project as the existing `codes.inf.mobile` app. TestFlight export checks the embedded project ID, remote notification background mode and production APNs entitlements in both the distribution profile and the exported app. For Android push, configure the optional repository secret `ANDROID_GOOGLE_SERVICES_JSON_BASE64` with the base64-encoded Firebase client file. The signing keys stay on their respective signing runners.

## Pairing

For a LAN invitation, the network owner can enable **Settings → Local Network → Allow local connections** and choose **Use local network** when connecting a phone. Keep both devices on the same private network. If the owner's address changes, pair again with a fresh QR code. See [Local Network](../../plugins/local-network/README.md) for the address format and limitations.

1. On the owner computer, choose **Settings → Devices → Connect phone**. This creates a network on `wss://relay.inf.codes/v1` on first use and shows the QR code. An existing network retains its relay. A loopback URL is only suitable for a local test.
2. On the phone, tap **Scan QR code** and point the camera at the computer screen. You can also choose a photo containing a single code or paste the invitation using **Enter invitation code**. Keep the one-time invitation private.
3. Tap **Connect** on the phone. Compare the seven emoji with those in **Devices** on the owner computer, in order. If they match, select **The emoji match** and **Approve pairing** on the computer. If they differ, cancel on the phone and decline on the computer.
4. The workspace opens after approval. Select an online computer to open a chat. The native transport restores the saved profile on subsequent launches.

If a computer revoked the phone, it may still be listed as offline. Choose **Connect phone** on the owner computer to get a new QR code. On the phone, open **Devices → Connect computer → Scan QR code** and confirm the new pairing as above. The old connection stays in place until approval. You can cancel or return to the workspace without losing it. Switching networks replaces the phone’s local pairing and does not revoke its membership on the old owner computer.

Invitations expire after two minutes. If an invitation expires or is declined, request a fresh one. Camera permission is optional for photo import and manual entry. A phone can call the connected computers and cannot register a local agent binary.

Run `bun test ./apps/mobile/bridge.test.ts` from the repository root for offline pairing state tests. The browser test in `packages/ui-runtime/tests/mobile.browser.ts` exercises the embedded workbench with the native transport and a loopback relay. Camera and photo permissions require a native app build.
