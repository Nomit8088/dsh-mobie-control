//! Android JNI bindings for `cetus-iroh-core`.
//!
//! Kotlin class: `dev.dshmobile.nativemod.CetusIrohNative`.
//! Compiled via `cargo ndk -t arm64-v8a -t x86_64` into `libcetus_iroh_android.so`.

use std::sync::{Arc, Mutex, OnceLock};

use cetus_iroh_core::{CetusIrohNode, NodeConfig};
use jni::{
    JNIEnv, JavaVM,
    objects::{GlobalRef, JClass, JObject, JString, JValue},
    sys::{jint, jlong, jstring},
};

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static NODE_SLOT: OnceLock<Mutex<Option<Arc<CetusIrohNode>>>> = OnceLock::new();

fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("cetus-iroh-android")
            .build()
            .expect("failed to build tokio runtime")
    })
}

fn node_slot() -> &'static Mutex<Option<Arc<CetusIrohNode>>> {
    NODE_SLOT.get_or_init(|| Mutex::new(None))
}

fn get_string(env: &mut JNIEnv, s: JString) -> Result<String, String> {
    env.get_string(&s)
        .map(|j| j.into())
        .map_err(|e| format!("jni string read failed: {e}"))
}

fn make_jstring(env: &mut JNIEnv, s: &str) -> jstring {
    env.new_string(s)
        .map(|j| j.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

fn throw_runtime(env: &mut JNIEnv, msg: &str) {
    let _ = env.throw_new("java/lang/RuntimeException", msg);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeStart(
    mut env: JNIEnv,
    _class: JClass,
    config_json: JString,
    listener: JObject,
) -> jstring {
    let raw_cfg = match get_string(&mut env, config_json) {
        Ok(v) => v,
        Err(e) => {
            throw_runtime(&mut env, &e);
            return std::ptr::null_mut();
        }
    };
    let config: NodeConfig = match serde_json::from_str(&raw_cfg) {
        Ok(c) => c,
        Err(e) => {
            throw_runtime(&mut env, &format!("invalid NodeConfig JSON: {e}"));
            return std::ptr::null_mut();
        }
    };

    let vm: JavaVM = match env.get_java_vm() {
        Ok(v) => v,
        Err(e) => {
            throw_runtime(&mut env, &format!("get_java_vm failed: {e}"));
            return std::ptr::null_mut();
        }
    };
    let global_listener: GlobalRef = match env.new_global_ref(listener) {
        Ok(g) => g,
        Err(e) => {
            throw_runtime(&mut env, &format!("new_global_ref failed: {e}"));
            return std::ptr::null_mut();
        }
    };

    let callback: cetus_iroh_core::EventCallback = Arc::new(move |event| {
        let Ok(json) = serde_json::to_string(&event) else {
            return;
        };
        if let Ok(mut guard) = vm.attach_current_thread() {
            if let Ok(jstr) = guard.new_string(&json) {
                if let Err(err) = guard.call_method(
                    global_listener.as_obj(),
                    "onIrohEvent",
                    "(Ljava/lang/String;)V",
                    &[JValue::Object(&jstr)],
                ) {
                    let _ = guard.exception_describe();
                    let _ = guard.exception_clear();
                    eprintln!("cetus-iroh-android: onIrohEvent callback failed: {err:?}");
                }
            }
        }
    });

    // Shut down any prior instance before starting a new one
    let prev = node_slot().lock().unwrap().take();
    if let Some(old) = prev {
        runtime().block_on(old.shutdown());
    }

    match runtime().block_on(CetusIrohNode::start(config, callback)) {
        Ok(node) => {
            let id = node.endpoint_id();
            *node_slot().lock().unwrap() = Some(node);
            make_jstring(&mut env, &id)
        }
        Err(err) => {
            throw_runtime(&mut env, &format!("iroh start failed: {err:#}"));
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeConnect(
    mut env: JNIEnv,
    _class: JClass,
    remote_endpoint_id: JString,
    alpn: JString,
    relay_url: JString,
    direct_addrs_json: JString,
) -> jstring {
    let node = match node_slot().lock().unwrap().clone() {
        Some(n) => n,
        None => {
            throw_runtime(&mut env, "iroh node not started");
            return std::ptr::null_mut();
        }
    };
    let remote = match get_string(&mut env, remote_endpoint_id) {
        Ok(v) => v,
        Err(e) => {
            throw_runtime(&mut env, &e);
            return std::ptr::null_mut();
        }
    };
    let alpn_str = match get_string(&mut env, alpn) {
        Ok(v) => v,
        Err(e) => {
            throw_runtime(&mut env, &e);
            return std::ptr::null_mut();
        }
    };
    let relay_str = if relay_url.is_null() {
        None
    } else {
        get_string(&mut env, relay_url).ok().filter(|s| !s.is_empty())
    };
    let direct_addrs: Vec<String> = if direct_addrs_json.is_null() {
        vec![]
    } else {
        get_string(&mut env, direct_addrs_json)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    };

    match runtime().block_on(node.connect(&remote, &alpn_str, relay_str.as_deref(), direct_addrs)) {
        Ok(info) => match serde_json::to_string(&info) {
            Ok(json) => make_jstring(&mut env, &json),
            Err(e) => {
                throw_runtime(&mut env, &format!("serialize info failed: {e}"));
                std::ptr::null_mut()
            }
        },
        Err(err) => {
            throw_runtime(&mut env, &format!("iroh connect failed: {err:#}"));
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeSendText(
    mut env: JNIEnv,
    _class: JClass,
    conn_id: jlong,
    text: JString,
) {
    let node = match node_slot().lock().unwrap().clone() {
        Some(n) => n,
        None => {
            throw_runtime(&mut env, "iroh node not started");
            return;
        }
    };
    let payload = match get_string(&mut env, text) {
        Ok(v) => v,
        Err(e) => {
            throw_runtime(&mut env, &e);
            return;
        }
    };
    if let Err(err) = node.send_text(conn_id as u64, payload) {
        throw_runtime(&mut env, &format!("send_text failed: {err:#}"));
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeCloseConnection(
    mut env: JNIEnv,
    _class: JClass,
    conn_id: jlong,
    code: jint,
    reason: JString,
) {
    let Some(node) = node_slot().lock().unwrap().clone() else {
        return;
    };
    let reason_str = if reason.is_null() {
        String::new()
    } else {
        get_string(&mut env, reason).unwrap_or_default()
    };
    node.close_connection(conn_id as u64, code as u32, &reason_str);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeProbePath(
    mut env: JNIEnv,
    _class: JClass,
    conn_id: jlong,
) -> jstring {
    let Some(node) = node_slot().lock().unwrap().clone() else {
        return make_jstring(&mut env, r#"{"path":"unknown"}"#);
    };
    let snap = node.probe_path(conn_id as u64);
    let json = serde_json::to_string(&snap).unwrap_or_else(|_| r#"{"path":"unknown"}"#.into());
    make_jstring(&mut env, &json)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeNetworkChanged(
    _env: JNIEnv,
    _class: JClass,
) {
    let Some(node) = node_slot().lock().unwrap().clone() else {
        return;
    };
    runtime().spawn(async move {
        node.network_changed().await;
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_dshmobile_nativemod_CetusIrohNative_nativeStop(
    _env: JNIEnv,
    _class: JClass,
) {
    let prev = node_slot().lock().unwrap().take();
    if let Some(node) = prev {
        runtime().block_on(node.shutdown());
    }
}
