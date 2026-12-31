# Local Network

Local Network (`inf.local-network` 1.0.0) is an optional Inf plugin for pairing devices on a trusted Wi-Fi or Ethernet network. Local connections start off. Enabling the plugin alone does not open a port.

## Pair a device

1. On the computer that owns the Inf network, enable **Local Network** in **Plugins**. If you have no network yet, go to **Inf Devices → Create network** first.
2. Open **Settings → Local Network** and turn on **Allow local connections**. Wait for **Available** and a private address such as `ws://192.168.1.5:38886/v1/lan`.
3. Keep both devices on the same local network. In **Inf Devices**, choose **Connect phone** or **Add computer or server**. Select **Use local network** before creating the QR code or invitation. Leaving it unchecked uses the usual relay.
4. Scan the QR code in Inf or enter the one-time invitation on the new device. Compare all seven emoji in order on both screens. Approve on the owner computer only if they match.

The address identifies the local transport. It grants no access on its own. Every new device still needs an invitation and approval. Inf Devices handles pairing and revocation. A phone or a remote computer can inspect the selected computer’s status but cannot change the listener.

## Check the connection

A device paired over LAN depends on the owner computer staying on the same network with the same IP address. If that address changes, open **Local Network** on the owner, select **Refresh** and create a fresh invitation. The page also checks on focus and every 30 seconds while visible. If the address is unavailable, check the owner’s network connection and any error shown there.

Turn off **Allow local connections** to stop the local listener. This interrupts LAN connections. Use **Inf Devices** to revoke a device’s access.

## Implementation and tests

The TypeScript server exposes `status({})` and `configure({ enabled: boolean })`. It validates private IPv4 endpoints and returns only the enabled state, usable address and any error. Core owns the listener, network selection, authentication and saved preference through the SDK’s `lan.manage` capability. The React view uses `network.list` to identify a local owner and calls the plugin through its two declared RPCs.

Run `bun test ./plugins/local-network/tests ./plugins/devices/tests/invitations.test.ts` from the repository root. The tests use simulated host responses and local React rendering. They open no network ports.
