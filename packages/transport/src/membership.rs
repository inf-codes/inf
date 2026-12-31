//! A single pinned owner signs each complete membership snapshot. A peer can
//! forward that snapshot, but cannot add its own members or roll it back.
use crate::{Config, Error, Identity, Result, Role};
use ed25519_dalek::{Signature, Signer, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
};
use uuid::Uuid;

impl Identity {
    pub fn fingerprint(&self) -> String {
        hex::encode_upper(Sha256::digest(
            serde_json::to_vec(self).expect("serializable identity"),
        ))
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Membership {
    pub owner: String,
    pub version: u64,
    pub members: Vec<Identity>,
    signature: String,
}

pub(crate) fn proof(route: &str, message: &[u8], signature: &str) -> Result<()> {
    let mut public = [0; 32];
    hex::decode_to_slice(route, &mut public).map_err(|_| Error::Untrusted)?;
    let mut sig = [0; 64];
    hex::decode_to_slice(signature, &mut sig).map_err(|_| Error::Untrusted)?;
    VerifyingKey::from_bytes(&public)
        .map_err(|_| Error::Untrusted)?
        .verify_strict(message, &Signature::from_bytes(&sig))
        .map_err(|_| Error::Untrusted)
}

impl Membership {
    fn body(&self) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            "inf-membership-v1",
            &self.owner,
            self.version,
            &self.members,
        ))?)
    }

    pub fn issue(config: &Config, members: Vec<Identity>) -> Result<Self> {
        if config.membership.is_some() && !config.is_owner() {
            return Err(Error::OwnerOnly);
        }
        let mut registry = Self {
            owner: config.identity().route,
            version: config.version().checked_add(1).ok_or(Error::Protocol)?,
            members,
            signature: String::new(),
        };
        registry.signature = hex::encode(config.signer().sign(&registry.body()?).to_bytes());
        Ok(registry)
    }

    pub fn verify(&self, pin: &str) -> Result<()> {
        if self.owner != pin
            || self.version == 0
            || !self
                .members
                .iter()
                .any(|d| d.route == pin && d.role == Role::Node)
        {
            return Err(Error::Untrusted);
        }
        proof(pin, &self.body()?, &self.signature)
    }
}

impl Config {
    pub(crate) fn is_owner(&self) -> bool {
        self.membership
            .as_ref()
            .is_some_and(|r| r.owner == self.identity().route)
    }

    pub(crate) fn version(&self) -> u64 {
        self.membership.as_ref().map_or(0, |r| r.version)
    }

    pub(crate) fn adopt(&mut self, owner: &str, registry: Membership) -> Result<()> {
        if registry.owner != owner || registry.version <= self.version() {
            return Err(Error::Untrusted);
        }
        let this = self.identity();
        self.trusted = registry
            .members
            .iter()
            .filter(|d| **d != this)
            .cloned()
            .collect();
        self.membership = Some(registry);
        self.validate()
    }

    // Only signed public identities are appended here. The private key file
    // remains immutable and a crash cannot partially overwrite an older roster.
    pub(crate) fn persist_membership(&self) -> Result<()> {
        let (Some(dir), Some(m)) = (&self.profile, &self.membership) else {
            return Ok(());
        };
        let prefix = format!("members-{}-", self.network_id);
        let target = dir.join(format!("{prefix}{}.json", m.version));
        if target.try_exists()? {
            return Err(Error::Config("membership version already exists"));
        }
        let tmp = dir.join(format!(".members-{}", Uuid::new_v4()));
        let mut file = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        let mut out = file.create_new(true).write(true).open(&tmp)?;
        out.write_all(&serde_json::to_vec(m)?)?;
        out.sync_all()?;
        fs::rename(tmp, target)?;
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    }

    pub(crate) fn restore_membership(&mut self) -> Result<()> {
        let (Some(dir), Some(base)) = (&self.profile, &self.membership) else {
            return Ok(());
        };
        let owner = base.owner.clone();
        let prefix = format!("members-{}-", self.network_id);
        let mut version = base.version;
        let mut latest = None;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(v) = name
                .to_str()
                .and_then(|n| n.strip_prefix(&prefix))
                .and_then(|n| n.strip_suffix(".json"))
                .and_then(|s| s.parse::<u64>().ok())
                && v > version
            {
                version = v;
                latest = Some(entry.path());
            }
        }
        if let Some(path) = latest {
            if !path.symlink_metadata()?.is_file() {
                return Err(Error::Config("invalid membership file"));
            }
            let mut data = Vec::new();
            fs::File::open(path)?.take(65536).read_to_end(&mut data)?;
            let membership: Membership = serde_json::from_slice(&data)?;
            if version != membership.version {
                return Err(Error::Untrusted);
            }
            self.adopt(&owner, membership)?;
        }
        Ok(())
    }
}
