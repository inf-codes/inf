use crate::{Error, Result, membership::Membership, wire};
use ed25519_dalek::SigningKey;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, DirBuilder, OpenOptions},
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

pub(crate) const NOISE: &str = "Noise_KK_25519_ChaChaPoly_SHA256";
const MAX_CONFIG: u64 = 64 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Node,
    Client,
}

/// Only this public part may be exchanged out of band.
#[derive(Clone, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Identity {
    pub network_id: String,
    pub device_id: String,
    pub role: Role,
    pub route: String,
    pub public_key: String,
}

/// Contains device secrets. Do not send this object to the UI or the relay.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Config {
    pub relay_url: String,
    pub device_id: String,
    pub network_id: String,
    pub role: Role,
    signing_seed: [u8; 32],
    private_key: [u8; 32],
    public_key: String,
    pub(crate) trusted: Vec<Identity>,
    #[serde(default)]
    pub(crate) membership: Option<Membership>,
    #[serde(skip)]
    pub(crate) profile: Option<std::path::PathBuf>,
}

impl Config {
    // Rehydrate just the disposable guest channel, never a persistent device
    // or a membership. Its issuer and all five keys are covered by the same
    // owner signature as in a legacy invitation.
    pub(crate) fn guest_channel(
        relay_url: String,
        network_id: String,
        [
            signing_seed,
            private_key,
            public_key,
            issuer_route,
            issuer_key,
        ]: [[u8; 32]; 5],
    ) -> Self {
        let issuer = Identity {
            device_id: "issuer".into(),
            network_id: network_id.clone(),
            role: Role::Node,
            route: hex::encode(issuer_route),
            public_key: hex::encode(issuer_key),
        };
        Self {
            network_id,
            relay_url,
            device_id: "guest".into(),
            role: Role::Client,
            signing_seed,
            private_key,
            public_key: hex::encode(public_key),
            trusted: vec![issuer],
            membership: None,
            profile: None,
        }
    }

    pub fn new(relay_url: &str, network_id: &str, device_id: &str, role: Role) -> Result<Self> {
        let keys = snow::Builder::new(NOISE.parse()?).generate_keypair()?;
        let config = Self {
            network_id: network_id.into(),
            device_id: device_id.into(),
            relay_url: relay_url.into(),
            role,
            signing_seed: wire::random()?,
            private_key: keys
                .private
                .as_slice()
                .try_into()
                .map_err(|_| Error::Protocol)?,
            public_key: hex::encode(&keys.public),
            trusted: Vec::new(),
            membership: None,
            profile: None,
        };
        config.validate()?;
        Ok(config)
    }

    pub fn identity(&self) -> Identity {
        Identity {
            network_id: self.network_id.clone(),
            device_id: self.device_id.clone(),
            role: self.role,
            route: hex::encode(self.signer().verifying_key().as_bytes()),
            public_key: self.public_key.clone(),
        }
    }

    /// The caller is responsible for authenticating this identity before pinning it.
    pub fn trust(&mut self, peer: Identity) -> Result<()> {
        self.trusted.push(peer);
        if let Err(error) = self.validate() {
            self.trusted.pop();
            return Err(error);
        }
        Ok(())
    }

    pub fn owner(relay_url: &str, device_id: &str) -> Result<Self> {
        Ok(Self::mesh(relay_url, &[device_id], &[])?.remove(0))
    }

    pub fn mesh(relay_url: &str, nodes: &[&str], clients: &[&str]) -> Result<Vec<Self>> {
        let count = nodes.len() + clients.len();
        if nodes.is_empty() || count > wire::MAX_PEERS + 1 {
            return Err(Error::Config(
                "expected one or more nodes within mesh limits",
            ));
        }
        let network = Uuid::new_v4().to_string();
        let mut configs = nodes
            .iter()
            .map(|id| (*id, Role::Node))
            .chain(clients.iter().map(|id| (*id, Role::Client)))
            .map(|(id, role)| Self::new(relay_url, &network, id, role))
            .collect::<Result<Vec<_>>>()?;
        if configs[0].endpoint()?.path() != "/v1" {
            return Err(Error::Config("a LAN route requires a signed invitation"));
        }
        let identities: Vec<_> = configs.iter().map(Self::identity).collect();
        let membership = Membership::issue(&configs[0], identities)?;
        for config in &mut configs {
            config.adopt(&membership.owner, membership.clone())?;
        }
        Ok(configs)
    }

    /// Create a new profile record exclusively. Never overwrite an existing identity.
    pub fn save(&self, profile: &Path) -> Result<()> {
        self.validate()?;
        let mut dir = DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.recursive(true).create(profile)?;
        check_profile(profile)?;
        self.write_new(&profile.join("mesh.json"))
    }

    fn write_new(&self, path: &Path) -> Result<()> {
        let mut file = OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        let mut out = file.create_new(true).write(true).open(path)?;
        out.write_all(&serde_json::to_vec(self)?)?;
        out.sync_all()?;
        Ok(())
    }

    // Only the native phone's explicit, approved re-pair flow may replace
    // its active identity. First-time setup still requires exclusive creation.
    pub(crate) fn replace_client(&self, profile: &Path, previous: &Identity) -> Result<()> {
        if self.role != Role::Client
            || previous.role != Role::Client
            || Self::load(profile)?.identity() != *previous
        {
            return Err(Error::Untrusted);
        }
        self.validate()?;
        let staged = profile.join(format!(".pair-{}", Uuid::new_v4()));
        self.write_new(&staged)?;
        fs::rename(staged, profile.join("mesh.json"))?;
        Ok(())
    }

    pub fn load(profile: &Path) -> Result<Self> {
        check_profile(profile)?;
        let path = profile.join("mesh.json");
        let meta = path.symlink_metadata()?;
        if !meta.is_file() || meta.len() > MAX_CONFIG {
            return Err(Error::Config(
                "expected a regular mesh.json within size limit",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.mode() & 0o077 != 0
                || meta.nlink() != 1
                || meta.uid() != profile.metadata()?.uid()
            {
                return Err(Error::Config(
                    "mesh.json must be private to the profile owner (0600)",
                ));
            }
        }
        let mut bytes = Vec::new();
        fs::File::open(path)?
            .take(MAX_CONFIG + 1)
            .read_to_end(&mut bytes)?;
        let mut config: Self =
            serde_json::from_slice(&bytes).map_err(|_| Error::Config("invalid mesh.json"))?;
        config.validate()?;
        config.profile = Some(profile.canonicalize()?);
        config.restore_membership()?;
        Ok(config)
    }

    pub(crate) fn signer(&self) -> SigningKey {
        SigningKey::from_bytes(&self.signing_seed)
    }
    pub(crate) fn private_key(&self) -> &[u8] {
        &self.private_key
    }

    pub(crate) fn endpoint(&self) -> Result<url::Url> {
        let url =
            url::Url::parse(&self.relay_url).map_err(|_| Error::Config("invalid relay URL"))?;
        let local = matches!(url.host(), Some(url::Host::Ipv4(ip)) if ip.is_loopback())
            || matches!(url.host(), Some(url::Host::Ipv6(ip)) if ip.is_loopback());
        // The separate LAN route is used by signed invitations only. Do not
        // relax the existing TLS requirement for normal relay endpoints.
        let lan = url.scheme() == "ws"
            && url.path() == "/v1/lan"
            && matches!(url.host(), Some(url::Host::Ipv4(ip)) if ip.is_private())
            && url.port().is_some_and(|port| port >= 1024);
        let relay = url.path() == "/v1" && (url.scheme() == "wss" || url.scheme() == "ws" && local);
        if !(relay || lan)
            || url.host().is_none()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || self.relay_url.len() > 1024
        {
            return Err(Error::Config(
                "expected wss://host/v1 or ws://loopback-ip:port/v1",
            ));
        }
        Ok(url)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        self.endpoint()?;
        if Uuid::parse_str(&self.network_id).is_err() || self.trusted.len() > wire::MAX_PEERS {
            return Err(Error::Config("invalid network or number of peers"));
        }
        let (mut ids, mut routes, mut keys) = (HashSet::new(), HashSet::new(), HashSet::new());
        let this = self.identity();
        for p in std::iter::once(&this).chain(self.trusted.iter()) {
            check_id(&p.device_id)?;
            if p.network_id != self.network_id
                || !wire::valid_route(&p.route)
                || !wire::valid_route(&p.public_key)
                || !ids.insert(&p.device_id)
                || !routes.insert(&p.route)
                || !keys.insert(&p.public_key)
            {
                return Err(Error::Config("duplicate or invalid device identity"));
            }
        }
        if let Some(registry) = &self.membership {
            registry.verify(&registry.owner)?;
            if !registry.members.contains(&this)
                || registry.members.len() != self.trusted.len() + 1
                || !self.trusted.iter().all(|p| registry.members.contains(p))
            {
                return Err(Error::Config("membership does not match local identities"));
            }
        }
        Ok(())
    }
}

fn check_profile(profile: &Path) -> Result<()> {
    let meta = profile.symlink_metadata()?;
    if !meta.is_dir() {
        return Err(Error::Config("expected profile directory"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o022 != 0 {
            return Err(Error::Config("profile writable by others"));
        }
    }
    Ok(())
}

pub(crate) fn check_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    {
        return Err(Error::Config("invalid device ID"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_profile_roundtrip_and_overwrite_refusal() -> Result<()> {
        let config = Config::mesh("ws://127.0.0.1:7766/v1", &["desktop"], &["phone"])?.remove(0);
        let profile = std::env::temp_dir().join(format!("inf-mesh-{}", Uuid::new_v4()));
        config.save(&profile)?;
        let loaded = Config::load(&profile)?;
        assert_eq!(loaded.identity().route, config.identity().route);
        assert_eq!(loaded.trusted[0].public_key, config.trusted[0].public_key);
        assert!(config.save(&profile).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(profile.join("mesh.json").metadata()?.mode() & 0o777, 0o600);
            let linked = profile.join("linked");
            fs::create_dir(&linked)?;
            std::os::unix::fs::symlink(profile.join("mesh.json"), linked.join("mesh.json"))?;
            assert!(Config::load(&linked).is_err());
        }
        Ok(())
    }

    #[test]
    fn reject_remote_plaintext_and_duplicate_ids() {
        for url in [
            "ws://example.test/v1",
            "ws://192.168.10.1/v1",
            "ws://example.test:7766/v1/lan",
            "ws://203.0.113.1:7766/v1/lan",
            "ws://0.0.0.0:7766/v1/lan",
            "ws://192.168.10.1/v1/lan",
            "ws://192.168.10.1:7766/v1/lan?token=x",
            "wss://example.test/v2",
            "wss://user@host/v1",
        ] {
            assert!(Config::mesh(url, &["a"], &[]).is_err());
            assert!(Config::new(url, &Uuid::new_v4().to_string(), "phone", Role::Client).is_err());
        }
        assert!(Config::mesh("wss://example.test/v1", &["a"], &["a"]).is_err());
        assert!(Config::owner("ws://192.168.10.1:7766/v1/lan", "a").is_err());
    }
}
