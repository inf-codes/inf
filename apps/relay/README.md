# Inf Relay

Relay is a transient WebSocket router. One process can serve multiple networks.
It holds no application database. The relay sees network UUIDs, opaque routing
public keys, subscriptions, packet sizes, timing and network addresses. Device
names, Noise identities, membership changes and application data travel inside
authenticated peer sessions.

The shared production address for this protocol is `wss://relay.inf.codes/v1`.
The older `/v1/state` endpoint serves a separate protocol. See
[production deployment and migration](../../deployment/relay/README.md)
for the Linux runner, nginx route, health checks and rollback.

## Local use

```sh
cargo build --locked -p inf-relay
inf-relay serve 127.0.0.1:7766
```

Run the binary from Cargo's output directory or add that directory to PATH.
The address must be loopback. For remote clients, forward WebSocket upgrades
on exactly `/v1` from a TLS reverse proxy to this listener. Configure clients
with `wss://your-host/v1`. The client validates certificates against WebPKI
roots. Cleartext WebSockets accept only explicit loopback IPs.

Prefer the owner-confirmed [pairing flow](../../packages/transport/README.md)
for independent devices. For an isolated fixture on one trusted host, this
command creates five separate profiles. The first node is the owner.

```sh
inf-relay provision ws://127.0.0.1:7766/v1 \
  node:desktop=./profiles/desktop node:laptop=./profiles/laptop \
  node:runner=./profiles/runner client:phone1=./profiles/phone1 \
  client:phone2=./profiles/phone2
```

Provisioning is an offline operation. It creates private `mesh.json` files
and refuses to overwrite an existing identity. Never put these files in a
repository or expose them to the routing server. Only a trusted local
administrator should use bulk provisioning. The serving process never loads
a device profile.

## Bounds and failure behavior

- At most 256 connections, with a five-second handshake timeout. Each socket
  must prove control of its Ed25519 routing key against a random challenge.
- A route can watch 32 peers. Both must subscribe in the same network. Sender
  IDs come from authenticated sockets. A connection cannot write a sender ID.
- Each connection accepts at most 256 frames and 8 MiB per one-second window.
  Messages and individual frames are capped at 65,600 bytes. The outbound
  channel holds 64 records. Overloaded connections close.
- Sessions exchange heartbeats. Offline destinations have no persistent queue.
  Clients reconnect with backoff and negotiate new Noise sessions.
- For public deployments, also rate-limit WebSocket upgrades and connection
  counts at the TLS proxy. Any self-generated routing key can open a connection.
  Device authority comes from the pinned membership inside the encrypted link.

Run `cargo test --locked -p inf-relay -p inf-transport`. The tests use isolated
loopback listeners, including a full five-device mesh, routing isolation,
restarts, enrollment, revocation and the native client ABI.
