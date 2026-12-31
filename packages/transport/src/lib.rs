//! End-to-end RPC for outbound Inf clients. Only routing metadata reaches Relay.
mod config;
mod enrollment;
pub mod ffi;
mod link;
mod membership;
mod node;
#[doc(hidden)]
pub mod wire;

pub use config::{Config, Identity, Role};
pub use enrollment::{Invitation, Lan, Pairing, PendingDevice};
pub use node::{Handler, Node, Peer};

/// Default endpoint for new networks. Existing profiles keep their original URL.
pub const PRODUCTION_RELAY: &str = "wss://relay.inf.codes/v1";

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid mesh configuration: {0}")]
    Config(&'static str),
    #[error("untrusted device")]
    Untrusted,
    #[error("no client profile is paired")]
    NotPaired,
    #[error("invalid, expired or already used invitation")]
    Invitation,
    #[error("membership changes require the network owner")]
    OwnerOnly,
    #[error("peer is offline")]
    Offline,
    #[error("transport queue is full")]
    Busy,
    #[error("connection lost or timed out after dispatch; result unknown")]
    OutcomeUnknown,
    #[error("message exceeds transport limit")]
    TooLarge,
    #[error("invalid session or message")]
    Protocol,
    #[error("peer could not return a response; check operation status")]
    Remote,
    #[error("transport I/O: {0}")]
    Io(#[from] std::io::Error),
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Config(_) => "invalid_mesh",
            Self::Untrusted => "untrusted_device",
            Self::NotPaired => "not_paired",
            Self::Invitation => "invalid_invitation",
            Self::OwnerOnly => "owner_required",
            Self::Offline => "peer_offline",
            Self::Busy => "transport_busy",
            Self::OutcomeUnknown => "outcome_unknown",
            Self::TooLarge => "message_too_large",
            Self::Protocol => "transport_protocol",
            Self::Remote => "remote_response_failed",
            Self::Io(_) => "transport_io",
        }
    }
}

impl From<snow::Error> for Error {
    fn from(_: snow::Error) -> Self {
        Self::Protocol
    }
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Protocol
    }
}

impl From<tokio_tungstenite::tungstenite::Error> for Error {
    fn from(_: tokio_tungstenite::tungstenite::Error) -> Self {
        Self::Offline
    }
}
