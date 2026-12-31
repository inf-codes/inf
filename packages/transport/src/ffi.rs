//! Small native ABI for an Expo module. Requests and replies are UTF-8 JSON.
//! Only outbound client calls are allowed. The JS runtime receives no keys.
use crate::{Config, Error, Node, Pairing, Result, Role};
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString, c_char},
    path::Path,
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
    let node = Node::start(
        config,
        Arc::new(
            |_, _| json!({"error":{"code":"client_only","message":"Clients cannot execute RPC"}}),
        ),
    )?;
    let result = json!({"deviceId":node.device_id()});
    *slot = Some(Arc::new(node));
    Ok(result)
}

fn cancel() {
    if let Some(slot) = PAIRING.lock().unwrap().take() {
        slot.active.store(false, Ordering::Release);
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
        "open" => open(profile()?),
        "close" => {
            cancel();
            CLIENT.lock().unwrap().take();
            Ok(Value::Null)
        }
        "pair.begin" => {
            let mut slot = PAIRING.lock().unwrap();
            if slot.is_some() || CLIENT.lock().unwrap().is_some() {
                return Err(Error::Busy);
            }
            let pairing = Pairing::begin_for(field("token")?, Role::Client)?;
            let info = json!({"fingerprint":pairing.fingerprint()});
            *slot = Some(NativePairing {
                active: Arc::new(AtomicBool::new(true)),
                request: Some(pairing),
            });
            Ok(info)
        }
        "pair.finish" => {
            let profile = profile()?;
            let (pairing, active) = {
                let mut slot = PAIRING.lock().unwrap();
                let pending = slot.as_mut().ok_or(Error::Invitation)?;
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
            slot.take();
            let config = result?;
            if config.role != Role::Client {
                return Err(Error::Untrusted);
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
