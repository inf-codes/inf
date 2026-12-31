//! Small native ABI for an Expo module. Requests and replies are UTF-8 JSON.
//! Only outbound client calls are allowed. The JS runtime receives no keys.
use crate::{Config, Error, Identity, Node, Pairing, Result, Role};
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString, c_char},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

static CLIENT: Mutex<Option<Arc<Node>>> = Mutex::new(None);
static PAIRING: Mutex<Option<NativePairing>> = Mutex::new(None);

struct NativePairing {
    active: Arc<AtomicBool>,
    request: Option<Pairing>,
    profile: Option<PathBuf>,
    replacing: Option<Identity>,
}

fn client() -> Result<Arc<Node>> {
    CLIENT.lock().unwrap().clone().ok_or(Error::NotPaired)
}

fn open(profile: &Path) -> Result<Value> {
    let mut slot = CLIENT.lock().unwrap();
    if let Some(node) = slot.as_ref() {
        if node.snapshot().profile.as_deref() != Some(&profile.canonicalize()?) {
            return Err(Error::Busy);
        }
        return Ok(json!({"deviceId":node.device_id()}));
    }
    let config = Config::load(profile).map_err(|error| match error {
        Error::Io(ref io) if io.kind() == std::io::ErrorKind::NotFound => Error::NotPaired,
        other => other,
    })?;
    if config.role != Role::Client {
        return Err(Error::Untrusted);
    }
    let node = start_client(config)?;
    let result = json!({"deviceId":node.device_id()});
    *slot = Some(Arc::new(node));
    Ok(result)
}

fn start_client(config: Config) -> Result<Node> {
    Node::start(
        config,
        Arc::new(
            |_, _| json!({"error":{"code":"client_only","message":"Clients cannot execute RPC"}}),
        ),
    )
}

fn cancel() {
    if let Some(slot) = PAIRING.lock().unwrap().take() {
        slot.active.store(false, Ordering::Release);
    }
}

fn begin(token: &str, profile: Option<&Path>, replace: bool) -> Result<Value> {
    let active = Arc::new(AtomicBool::new(true));
    {
        let mut slot = PAIRING.lock().unwrap();
        if slot
            .as_ref()
            .and_then(|pending| pending.request.as_ref())
            .is_some_and(Pairing::expired)
        {
            slot.take();
        }
        if slot.is_some() {
            return Err(Error::Busy);
        }
        let replacing = if replace {
            let current = client()?.snapshot();
            let dir = profile.ok_or(Error::Protocol)?.canonicalize()?;
            if current.profile.as_ref() != Some(&dir) || current.role != Role::Client {
                return Err(Error::Untrusted);
            }
            Some(current.identity())
        } else {
            if CLIENT.lock().unwrap().is_some()
                || profile
                    .map(|p| p.join("mesh.json").try_exists())
                    .transpose()?
                    .unwrap_or(false)
            {
                return Err(Error::Busy);
            }
            None
        };
        *slot = Some(NativePairing {
            active: active.clone(),
            request: None,
            profile: profile.map(Path::to_path_buf),
            replacing,
        });
    }

    // Keep cancellation responsive during the relay handshake. A cancelled
    // worker must never replace a newer scan's reservation.
    let result = Pairing::begin_while(token, Some(Role::Client), || active.load(Ordering::Acquire));
    let mut slot = PAIRING.lock().unwrap();
    let pending = slot
        .as_mut()
        .filter(|p| Arc::ptr_eq(&p.active, &active))
        .ok_or(Error::Invitation)?;
    match result {
        Ok(pairing) => {
            let info = json!({"fingerprint":pairing.fingerprint()});
            pending.request = Some(pairing);
            Ok(info)
        }
        Err(error) => {
            slot.take();
            Err(error)
        }
    }
}

fn dispatch(request: Value) -> Result<Value> {
    let params = &request["params"];
    let field = |key: &str| {
        params[key]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(Error::Protocol)
    };
    let profile = || field("profile").map(Path::new);
    match request["method"].as_str().ok_or(Error::Protocol)? {
        "open" => {
            let slot = PAIRING.lock().unwrap();
            if slot.is_some() {
                return Err(Error::Busy);
            }
            open(profile()?)
        }
        "close" => {
            cancel();
            CLIENT.lock().unwrap().take();
            Ok(Value::Null)
        }
        method @ ("pair.begin" | "pair.replace") => {
            let token = field("token").map_err(|_| Error::Invitation)?;
            let bound = params.get("profile").map(|_| profile()).transpose()?;
            begin(token, bound, method == "pair.replace")
        }
        "pair.finish" => {
            let profile = profile()?;
            let (pairing, active) = {
                let mut slot = PAIRING.lock().unwrap();
                let pending = slot.as_mut().ok_or(Error::Invitation)?;
                if pending.profile.as_deref().is_some_and(|p| p != profile) {
                    return Err(Error::Invitation);
                }
                (
                    pending.request.take().ok_or(Error::Busy)?,
                    pending.active.clone(),
                )
            };
            let result = pairing.finish_while(|| active.load(Ordering::Acquire));
            let mut slot = PAIRING.lock().unwrap();
            if !active.load(Ordering::Acquire) {
                return Err(Error::Invitation);
            }
            let replacing = slot.take().ok_or(Error::Invitation)?.replacing;
            let mut config = result?;
            if config.role != Role::Client {
                return Err(Error::Untrusted);
            }
            if let Some(previous) = replacing {
                let mut current = CLIENT.lock().unwrap();
                let old = current.as_ref().ok_or(Error::NotPaired)?.snapshot();
                config.profile = Some(profile.canonicalize()?);
                if old.identity() != previous || old.profile != config.profile {
                    return Err(Error::Untrusted);
                }
                let next = start_client(config.clone())?;
                config.replace_client(profile, &previous)?;
                *current = Some(Arc::new(next));
                return Ok(json!({"deviceId":config.device_id}));
            }
            config.save(profile)?;
            open(profile)
        }
        "pair.cancel" => {
            cancel();
            Ok(Value::Null)
        }
        "peers" => Ok(serde_json::to_value(client()?.peers())?),
        "request" => {
            let node = client()?;
            let peer = field("peer")?;
            if !node
                .peers()
                .iter()
                .any(|d| d.device_id == peer && d.role == Role::Node)
            {
                return Err(Error::Untrusted);
            }
            let payload = params
                .get("payload")
                .filter(|p| p.is_object())
                .ok_or(Error::Protocol)?;
            node.request(peer, payload.clone())
        }
        _ => Err(Error::Protocol),
    }
}

/// Executes one synchronous request. The input is borrowed only for this call.
///
/// # Safety
/// `request_json` must be null or a readable NUL-terminated UTF-8 string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn inf_transport_call(request_json: *const c_char) -> *mut c_char {
    let result = std::panic::catch_unwind(|| {
        if request_json.is_null() {
            return Err(Error::Protocol);
        }
        // SAFETY: lifetime and termination are required by the C ABI contract.
        let bytes = unsafe { CStr::from_ptr(request_json) }.to_bytes();
        if bytes.len() > crate::link::MAX_MESSAGE + 8192 {
            return Err(Error::TooLarge);
        }
        dispatch(serde_json::from_slice(bytes)?)
    })
    .unwrap_or(Err(Error::Protocol));
    let response = match result {
        Ok(value) => json!({"result":value}),
        Err(error) => json!({"error":{"code":error.code(),"message":error.to_string()}}),
    };
    CString::new(response.to_string())
        .expect("JSON escapes NUL")
        .into_raw()
}

/// Releases the Rust-owned response returned by `inf_transport_call`.
///
/// # Safety
/// Pass null or one unmodified, not previously freed response pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn inf_transport_free(response: *mut c_char) {
    if !response.is_null() {
        // SAFETY: the response was allocated with CString::into_raw above.
        drop(unsafe { CString::from_raw(response) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        net::TcpListener,
        thread,
        time::{Duration, Instant},
    };

    #[test]
    fn cancellation_does_not_wait_for_a_stalled_relay_handshake() -> Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let config = Config::owner(&format!("ws://{}/v1", listener.local_addr()?), "owner")?;
        let owner = Node::start(config, Arc::new(|_, _| Value::Null))?;
        let invitation = owner.invite("phone", Role::Client)?;
        let worker = thread::spawn(move || begin(&invitation.qr_token, None, false));
        let deadline = Instant::now() + Duration::from_secs(3);
        while PAIRING.lock().unwrap().is_none() {
            assert!(Instant::now() < deadline, "no handshake reservation");
            thread::sleep(Duration::from_millis(5));
        }
        let start = Instant::now();
        cancel();
        assert!(matches!(worker.join().unwrap(), Err(Error::Invitation)));
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(PAIRING.lock().unwrap().is_none());
        Ok(())
    }
}
