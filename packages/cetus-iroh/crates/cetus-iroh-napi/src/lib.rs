//! Node.js N-API bindings for `cetus-iroh-core`.
//!
//! Loaded directly by `@dsh-mobile/bridge`, `@dsh-mobile/mac-computer-daemon`, and
//! `@dsh-mobile/bot-runtime` without spawning any child process.

use std::sync::{Arc, OnceLock};

use cetus_iroh_core::{CetusIrohNode, NodeConfig};
use napi::{
    Result,
    bindgen_prelude::*,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("cetus-iroh-napi")
            .build()
            .expect("failed to build tokio runtime")
    })
}

#[napi]
pub struct NativeIrohNode {
    inner: Arc<CetusIrohNode>,
}

#[napi]
impl NativeIrohNode {
    /// Start an iroh Endpoint. `config_json` is a JSON-encoded `NodeConfig`.
    /// `on_event` receives JSON-encoded `IrohEvent` strings.
    #[napi(factory)]
    pub async fn start(
        config_json: String,
        on_event: ThreadsafeFunction<String, Unknown<'static>, String, Status, false, true>,
    ) -> Result<Self> {
        let config: NodeConfig = serde_json::from_str(&config_json)
            .map_err(|e| Error::from_reason(format!("invalid NodeConfig JSON: {e}")))?;

        let callback: cetus_iroh_core::EventCallback = Arc::new(move |event| {
            if let Ok(json) = serde_json::to_string(&event) {
                let _ = on_event.call(json, ThreadsafeFunctionCallMode::NonBlocking);
            }
        });

        let inner = runtime()
            .spawn(async move { CetusIrohNode::start(config, callback).await })
            .await
            .map_err(|e| Error::from_reason(format!("task join error: {e}")))?
            .map_err(|e| Error::from_reason(format!("iroh start failed: {e:#}")))?;

        Ok(Self { inner })
    }

    #[napi]
    pub fn endpoint_id(&self) -> String {
        self.inner.endpoint_id()
    }

    #[napi]
    pub fn local_addrs(&self) -> Vec<String> {
        self.inner.local_addrs()
    }

    #[napi]
    pub async fn wait_online(&self, timeout_ms: u32) -> Result<()> {
        let inner = Arc::clone(&self.inner);
        runtime()
            .spawn(async move { inner.wait_online(timeout_ms as u64).await })
            .await
            .map_err(|e| Error::from_reason(format!("wait_online join error: {e}")))?;
        Ok(())
    }

    /// Connect to a remote EndpointId and return JSON-encoded `ConnectionInfo`.
    #[napi]
    pub async fn connect(
        &self,
        remote_endpoint_id: String,
        alpn: String,
        relay_url: Option<String>,
        direct_addrs: Option<Vec<String>>,
    ) -> Result<String> {
        let inner = Arc::clone(&self.inner);
        let info = runtime()
            .spawn(async move {
                inner
                    .connect(
                        &remote_endpoint_id,
                        &alpn,
                        relay_url.as_deref(),
                        direct_addrs.unwrap_or_default(),
                    )
                    .await
            })
            .await
            .map_err(|e| Error::from_reason(format!("connect join error: {e}")))?
            .map_err(|e| Error::from_reason(format!("iroh connect failed: {e:#}")))?;

        serde_json::to_string(&info)
            .map_err(|e| Error::from_reason(format!("serialize ConnectionInfo failed: {e}")))
    }

    #[napi]
    pub fn send_text(&self, conn_id: i64, text: String) -> Result<()> {
        self.inner
            .send_text(conn_id as u64, text)
            .map_err(|e| Error::from_reason(format!("send_text failed: {e:#}")))
    }

    #[napi]
    pub fn send_binary(&self, conn_id: i64, data: Buffer) -> Result<()> {
        self.inner
            .send_binary(conn_id as u64, data.to_vec())
            .map_err(|e| Error::from_reason(format!("send_binary failed: {e:#}")))
    }

    #[napi]
    pub fn close_connection(&self, conn_id: i64, code: u32, reason: String) {
        self.inner.close_connection(conn_id as u64, code, &reason);
    }

    #[napi]
    pub fn probe_path(&self, conn_id: i64) -> Result<String> {
        let path = self.inner.probe_path(conn_id as u64);
        serde_json::to_string(&path)
            .map_err(|e| Error::from_reason(format!("serialize PathSnapshot failed: {e}")))
    }

    #[napi]
    pub async fn network_changed(&self) -> Result<()> {
        let inner = Arc::clone(&self.inner);
        runtime()
            .spawn(async move { inner.network_changed().await })
            .await
            .map_err(|e| Error::from_reason(format!("network_changed join error: {e}")))?;
        Ok(())
    }

    #[napi]
    pub async fn shutdown(&self) -> Result<()> {
        let inner = Arc::clone(&self.inner);
        runtime()
            .spawn(async move { inner.shutdown().await })
            .await
            .map_err(|e| Error::from_reason(format!("shutdown join error: {e}")))?;
        Ok(())
    }
}
