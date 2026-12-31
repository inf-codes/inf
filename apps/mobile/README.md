# Mobile workbench

The Expo client embeds the same React distribution as the desktop app in a WebView. The local Expo module `InfRelay` owns the native transport and pairing state. Server methods execute on the selected computer. See [transport](../../packages/transport/README.md) and [relay](../relay/README.md).

## Building

From the repository root, install the locked workspace with Bun and run `bun run build:core` to generate the catalog and native transport. Use the command for your target.

- `bun run --cwd apps/mobile build:ios` builds the Rust library for a physical arm64 iPhone.
- `bun apps/mobile/native.ts sim` targets an arm64 iOS simulator. The device and simulator builds use the same local library path. Rebuild it when changing targets.
- `bun run --cwd apps/mobile build:android` uses cargo-ndk for arm64-v8a and x86_64. Install the Android NDK and the matching Rust targets first.

Each command also embeds the current frontend. Use `bun run --cwd apps/mobile build:ui` after a UI-only edit. The native module requires a native Expo build. An Expo JavaScript export alone does not compile or install the module.

## Pairing

Create a network on the owner computer in Devices, invite a client and transfer the one-time token privately. Enter it in the mobile join prompt and approve the device on the owner. Select an online computer to open a chat. A phone can call the connected computers and cannot register a local agent binary.
