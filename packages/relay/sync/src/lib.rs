mod credentials;
mod host;
mod link;
mod network;
mod phone;
mod transport;
mod tunnel;

pub use credentials::{PRODUCTION_RELAY, public_tokens};
pub use host::Host;
pub use inf_codes_protocol::{Action, ActionError, Outcome, Snapshot};
pub use link::Remote;
pub use network::{Config, Device, Kind, Network, NodeState, View};
pub use phone::LocalPhones;
pub use transport::Endpoint;

use std::time::Duration;

#[derive(Default)]
struct Retry(u32);

impl Retry {
    async fn wait(&mut self) {
        tokio::time::sleep(Duration::from_millis(250 << self.0)).await;
        self.0 = (self.0 + 1).min(5);
    }
}
