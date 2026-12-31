use inf_relay::Relay;
use inf_transport::Config;
use std::{env, path::Path};

const HELP: &str = "inf-relay serve [127.0.0.1:7766]
inf-relay provision <wss://host/v1> node:<id>=<profile> ... [client:<id>=<profile> ...]";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args().skip(1);
    match args.next().as_deref() {
        Some("serve") => {
            let addr = args
                .next()
                .unwrap_or_else(|| "127.0.0.1:7766".to_owned())
                .parse()?;
            if args.next().is_some() {
                return Err(HELP.into());
            }
            let relay = Relay::bind(addr)?;
            println!("{}", relay.url());
            loop {
                std::thread::park();
            }
        }
        Some("provision") => {
            let url = args.next().ok_or(HELP)?;
            let devices = args.collect::<Vec<_>>();
            let (mut nodes, mut clients) = (Vec::new(), Vec::new());
            let mut profiles = std::collections::HashMap::new();
            for device in &devices {
                let (kind, rest) = device.split_once(':').ok_or(HELP)?;
                let (id, dir) = rest.split_once('=').ok_or(HELP)?;
                if dir.is_empty()
                    || profiles.insert(id, dir).is_some()
                    || Path::new(dir).join("mesh.json").symlink_metadata().is_ok()
                {
                    return Err("duplicate device or existing mesh.json".into());
                }
                match kind {
                    "node" => nodes.push(id),
                    "client" => clients.push(id),
                    _ => return Err(HELP.into()),
                }
            }
            for config in Config::mesh(&url, &nodes, &clients)? {
                config.save(Path::new(profiles[config.device_id.as_str()]))?;
                println!(
                    "provisioned {} in network {}",
                    config.device_id, config.network_id
                );
            }
        }
        Some("--help" | "-h") => println!("{HELP}"),
        _ => return Err(HELP.into()),
    }
    Ok(())
}
