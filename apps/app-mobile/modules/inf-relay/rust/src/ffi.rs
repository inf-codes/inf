use crate::{Outcome, control, exchange};

// Both native targets exchange UTF-8 JSON. No exception, diagnostic text,
// pointer or auth data crosses into the page.
fn invoke(call: fn(&str) -> Outcome, input: &str) -> String {
    std::panic::catch_unwind(|| serde_json::to_string(&call(input)).ok())
        .ok()
        .flatten()
        .unwrap_or_else(|| r#"{"Err":"failed"}"#.into())
}

#[cfg(not(target_os = "android"))]
mod apple {
    use super::*;
    use std::ffi::{CStr, CString, c_char};

    // Swift retains the input for the duration of this call. The caller must
    // return the newly allocated result to inf_relay_free exactly once.
    #[unsafe(no_mangle)]
    unsafe extern "C" fn inf_relay_call(input: *const c_char, blocking: bool) -> *mut c_char {
        if input.is_null() {
            return std::ptr::null_mut();
        }
        // SAFETY: the Expo module passes a NUL-terminated string via withCString.
        let Ok(input) = (unsafe { CStr::from_ptr(input) }).to_str() else {
            return std::ptr::null_mut();
        };
        CString::new(invoke(if blocking { exchange } else { control }, input))
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut())
    }

    #[unsafe(no_mangle)]
    unsafe extern "C" fn inf_relay_free(output: *mut c_char) {
        if !output.is_null() {
            // SAFETY: Swift passes only the original allocation from inf_relay_call.
            drop(unsafe { CString::from_raw(output) });
        }
    }

    #[cfg(test)]
    #[test]
    fn native_api_does_not_echo_invalid_links() {
        let input = c"{\"op\":\"preview\",\"link\":\"private\"}";
        // SAFETY: use the C entry point exactly as the Swift module does.
        unsafe {
            let response = inf_relay_call(input.as_ptr(), false);
            assert!(!response.is_null());
            assert_eq!(CStr::from_ptr(response), c"{\"Err\":\"invalid_payload\"}");
            inf_relay_free(response);
        }
    }
}

#[cfg(any(test, target_os = "android"))]
mod android {
    use super::*;
    use jni::{
        JNIEnv,
        objects::{JObject, JString},
        sys::{jboolean, jstring},
    };

    #[unsafe(no_mangle)]
    extern "system" fn Java_codes_inf_relay_InfRelayModule_call(
        mut env: JNIEnv<'_>,
        _module: JObject<'_>,
        input: JString<'_>,
        blocking: jboolean,
    ) -> jstring {
        let Ok(input) = env.get_string(&input) else {
            return std::ptr::null_mut();
        };
        let result = invoke(
            if blocking != 0 { exchange } else { control },
            &String::from(input),
        );
        env.new_string(result)
            .map(JString::into_raw)
            .unwrap_or(std::ptr::null_mut())
    }
}
