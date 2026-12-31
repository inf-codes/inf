//! The local relay is a second route to the existing mesh. It never accepts
//! Core RPC frames directly or replaces the network's configured relay.
use crate::{Core, Error, Result};
use inf_relay::Relay;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::net::{Ipv4Addr, SocketAddrV4};

#[cfg(unix)]
fn private_ip() -> Option<Ipv4Addr> {
    use nix::{ifaddrs::getifaddrs, net::if_::InterfaceFlags as Flags};
    // Avoid selecting VPN tunnels, virtual machine bridges and container
    // adapters instead of an active Ethernet or Wi-Fi interface.
    getifaddrs().ok()?.find_map(|iface| {
        let flags = iface.flags;
        if !flags.contains(Flags::IFF_UP | Flags::IFF_RUNNING)
            || flags.intersects(Flags::IFF_LOOPBACK | Flags::IFF_POINTOPOINT)
            || !["en", "eth", "wl", "lan", "bond"]
                .iter()
                .any(|prefix| iface.interface_name.starts_with(prefix))
        {
            return None;
        }
        let ip = iface.address?.as_sockaddr_in()?.ip();
        ip.is_private().then_some(ip)
    })
}

#[cfg(not(unix))]
fn private_ip() -> Option<Ipv4Addr> {
    // A UDP connect only selects a route. No datagram is sent.
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()? {
        std::net::SocketAddr::V4(addr) if addr.ip().is_private() => Some(*addr.ip()),
        _ => None,
    }
}

impl Core {
    pub(crate) fn restore_lan(&self) -> Result<()> {
        let plugin = {
            let db = self.0.db.read()?;
            db.query_row(
                "SELECT plugin FROM lan_listener WHERE enabled=1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        };
        if let Some(id) = plugin {
            if !self.0.plugins.get(&id).is_some_and(|p| p.manages_lan())
                || !self.0.mesh.node().is_some_and(|node| node.is_owner())
                || !Self::enabled(&*self.0.db.read()?, &id)?
            {
                return self.stop_lan(&*self.0.db.read()?, &id);
            }
            // Interface and bind failures are status errors. They must not
            // prevent a previously configured host from starting offline.
            self.lan(&id, "lan.status", json!({}), true)?;
        }
        Ok(())
    }

    pub(crate) fn stop_lan(&self, db: &Connection, plugin: &str) -> Result<()> {
        if db.execute(
            "UPDATE lan_listener SET enabled=0 WHERE plugin=? AND enabled=1",
            [plugin],
        )? != 0
        {
            self.0.lan.lock().unwrap().take();
        }
        Ok(())
    }

    pub(crate) fn lan(
        &self,
        plugin: &str,
        method: &str,
        input: Value,
        local: bool,
    ) -> Result<Value> {
        let configure = match method {
            "lan.status" if input == json!({}) => None,
            "lan.configure" if local && input.as_object().is_some_and(|m| m.len() == 1) => Some(
                input["enabled"]
                    .as_bool()
                    .ok_or_else(|| Error::invalid("Expected enabled flag"))?,
            ),
            _ => return Err(Error::invalid("Invalid local network parameters")),
        };
        // As elsewhere in the mesh, obtain the node before the database.
        // Take the listener lock last, including when disabling its plugin.
        let node = self.0.mesh.node();
        let db = self.0.db.read()?;
        self.require_enabled(&db, plugin)?;
        let off = json!({"enabled":false,"address":null});
        let (enabled, port, manager) = db
            .query_row(
                "SELECT enabled,port,plugin FROM lan_listener WHERE singleton=1",
                [],
                |row| {
                    Ok((
                        row.get::<_, bool>(0)?,
                        row.get::<_, u16>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
            .unwrap_or_default();
        if enabled && manager != plugin {
            return Err(Error::new(
                "permission_denied",
                "Another plugin manages the local network",
            ));
        }
        if configure == Some(false) {
            self.stop_lan(&db, plugin)?;
            return Ok(off);
        }
        if !enabled && configure.is_none() {
            return Ok(off);
        }
        let mut listener = self.0.lan.lock().unwrap();
        if !local {
            return Ok(json!({"enabled":enabled, "address":listener.as_ref().map(Relay::url)}));
        }
        let Some(node) = node.filter(|node| node.is_owner()) else {
            return Err(inf_transport::Error::OwnerOnly.into());
        };
        let unavailable = |reason: &str| json!({"enabled":enabled,"address":null,"error":reason});
        let Some(ip) = private_ip() else {
            listener.take();
            return Ok(unavailable(
                "Connect to a private Wi-Fi or Ethernet network and try again.",
            ));
        };
        if let Some(active) = listener.as_ref()
            && active.addr().ip() == ip
        {
            return Ok(json!({"enabled":true, "address":active.url()}));
        }
        // Preserve the port in existing invitations. Never quietly move to
        // another port if a different application acquired it while offline.
        listener.take();
        let relay = match Relay::bind_lan(SocketAddrV4::new(ip, port), node) {
            Ok(relay) => relay,
            Err(error) => {
                return Ok(unavailable(&format!(
                    "Cannot start the local network: {error}"
                )));
            }
        };
        if !enabled {
            db.execute(
                "INSERT INTO lan_listener VALUES(1,?,1,?) ON CONFLICT(singleton) DO UPDATE SET plugin=excluded.plugin,enabled=1,port=excluded.port",
                params![plugin, relay.addr().port()],
            )?;
        }
        let status = json!({"enabled":true,"address":relay.url()});
        *listener = Some(relay);
        Ok(status)
    }
}
