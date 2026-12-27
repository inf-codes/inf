mod desktop;
mod mobile;
mod transport;

pub use desktop::Desktop;
pub use mobile::Mobile;
pub use s5_protocol::{Action, ActionError, Outcome, Snapshot};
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
