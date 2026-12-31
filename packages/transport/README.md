# Inf transport

The synchronous Rust API normally owns one outbound WebSocket per registered device.
The host supplies a thread-safe RPC handler and decides which application
methods, scopes and resources each authenticated device can use. The relay has
no application permissions. See the [relay setup](../../apps/relay/README.md).

## Start a network

The [desktop pairing flow](../../apps/mobile/README.md#pairing) uses
`PRODUCTION_RELAY` (`wss://relay.inf.codes/v1`) when `network.create` omits
`relayUrl`. The app only connects after setup. `network.list` reports the
configured or default URL, `relayConnected` for the WebSocket and separate
online flags for authenticated peers. Existing profiles keep their URL.

1. On the first machine create `Config::owner(relay_url, device_id)?` and
   call `config.save(profile)?`. This creates a fresh network and owner keys.
2. On each launch call `Node::start(Config::load(profile)?, handler)?`. The
   handler takes the sender device ID and a JSON value, and returns JSON.
   Keep the returned Node alive. A handler referring to its host should
   capture a weak reference to avoid a cycle.
3. List peers with `node.peers()` and request JSON with
   `node.request(peer_id, payload)?`. Calls block for up to 30 seconds. Do
   not hold Core locks across a remote call. On `outcome_unknown` reconcile
   the operation ID with the executor before retrying. No request is replayed
   automatically on reconnect.
4. Bind local permissions and caches to the peer fingerprint. It covers the
   network, device ID, role and both public keys. A replacement device using
   the same name receives a different fingerprint.

## Optional local network

The network owner can enable the Local Network plugin's listener in Settings.
It binds one private IPv4 address and preserves the selected port in the Core
profile. The owner keeps its primary relay connection. On the owner, a running
listener adds `lanAddress` to `network.list`. Pass `lan: true` to
`network.invite` to issue a signed QR code or manual invitation for that
listener. Omitting the flag keeps the normal relay path.

A LAN invitation uses `ws://<private IPv4>:<port>/v1/lan`. WebSocket routing
metadata is visible on the local network. Application data stays inside the
same mutually authenticated Noise sessions. The listener accepts only signed
registrations from the owner's roster and its live LAN invitations. Pairing
still requires the owner to confirm the new device's fingerprint.

LAN-paired devices keep the IP and port in their profile and have no automatic
public relay fallback. If the owner changes IP, pair again. Disabling the
listener or its plugin closes active LAN connections and pending LAN invites.
The standalone relay and existing devices using it remain independent.

For integration testing on a trusted network, set `INF_TEST_LAN_IP` to the
owner's private IPv4 address when running `cargo test --locked -p inf-transport`
or `bun test apps/core/tests/lan.test.ts` with Core and the catalog built.
Without that flag the tests do not expose a LAN listener.

## Enroll and revoke

The owner calls `node.invite(device_id, Role::Client)?` for a phone or
`Role::Node` for a computer. Render `qrToken` locally for phone scanning.
Use `token` for manual entry. Both encode the same signed, one-time
invitation. Closing the QR dialog cancels the invitation. Do not log either
value or put it in a public link. Invitations expire after 120 seconds.

The new installation calls `Pairing::begin_for(token, expected_role)?`. It
generates its own permanent keys and sends a signed identity claim over a
separate two-party Noise channel. The token grants access only to that
temporary channel. The owner sees the claim in `node.pending()`. Compare
`pairing.fingerprint()` and the pending fingerprint on the two devices, then
call `node.approve(invitation_id, fingerprint)?` or
`node.cancel_invite(invitation_id)?`. The first valid identity binds the
invitation. A second identity cannot claim it. Finish on the new device
with `pairing.finish()?.save(profile)?`, then load the profile and start a
normal Node. All enrollment calls should run off the UI thread.

The owner calls `node.revoke(device_id)?`. Enrollment and revocation update
an Ed25519-signed, versioned membership snapshot. Connected devices exchange
snapshots inside their authenticated channel before accepting RPC. A newer
valid snapshot reconnects the transport, interrupting pending calls. When
loaded from disk, later snapshots are stored beside the immutable private
`mesh.json` as `members-<network>-<version>.json`. Keep the entire private
profile together. Use a single owning application for each profile.

Changes propagate when an authorized device with a newer signed snapshot is
reachable. Two isolated devices that only have the same old snapshot cannot
detect an unseen revocation. Hosts should require fresh authority for sensitive
operations during a partition. This implementation has one owner and no
owner transfer or recovery key.

## Protocol and native clients

Each pair uses Snow's Noise KK exchange with pinned X25519 public keys,
ChaChaPoly and SHA-256. The prologue binds the device identities. No command
travels in a handshake. Noise's ordered record counters reject replay and
new sessions use fresh handshakes. RPC envelopes up to 4 MiB are divided
into 60 KiB chunks inside the encrypted channel. Each connection permits 32
pending requests. A node shares eight concurrent handlers and 32 trusted
peers across its connections.

The native ABI in [inf_transport.h](include/inf_transport.h) exposes
`inf_transport_call` and `inf_transport_free` from the static and dynamic
libraries. Pass UTF-8 JSON `{"method":"peers","params":{}}`. The caller must
free the returned string once. Replies are `{"result":...}` or
`{"error":{"code":"...","message":"..."}}`. A successful transport request
wraps the remote application's response, including any application error.

| Method      | Parameters     | Result                             |
| ----------- | -------------- | ---------------------------------- |
| open        | profile        | deviceId, or error code not_paired |
| pair.begin  | token, profile | fingerprint                        |
| pair.finish | profile        | deviceId, with connection opened   |
| pair.cancel | none           | null                               |
| peers       | none           | peer array                         |
| request     | peer, payload  | remote response                    |
| close       | none           | null                               |

The native client accepts only the client role, with outbound calls to nodes.
It owns one active session per process. Supply the profile path from native
code using an app-private directory excluded from backups. Keep device keys
out of the React layer. Schedule calls on background threads. Cancelling a
pending approval may run on another thread.
