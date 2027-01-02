//! Self-hosted domestic iroh-relay server with Cetus Gateway loopback AccessControl.
//!
//! Designed to run alongside Gateway in the same docker-compose stack:
//! - HTTP/WebSocket relay listens on loopback (e.g. `127.0.0.1:3340`) behind Caddy TCP 443
//!   at path prefix `/iroh-relay`.
//! - QAD (QUIC Address Discovery) listens directly on UDP 7842 (cannot go through Caddy HTTP).
//! - AccessControl queries Gateway loopback `GET /internal/iroh/allow?endpointId=<id>` so
//!   only approved Cetus phones, Bridges, Mac Daemons, and Bot nodes can use this relay.

use std::{
    collections::HashMap,
    env,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use iroh_base::EndpointId;
use iroh_relay::server::{
    Access, AccessControl, ClientRequest, QuicConfig, RelayConfig, Server, ServerConfig,
    reloading_resolver,
};
use serde::Deserialize;
use tracing::{info, warn};

const ALLOW_CACHE_TTL: Duration = Duration::from_secs(15);

#[derive(Debug)]
struct GatewayAccessControl {
    auth_url: Option<String>,
    auth_token: Option<String>,
    client: reqwest::Client,
    cache: Mutex<HashMap<EndpointId, Instant>>,
}

#[derive(Deserialize)]
struct AllowResponse {
    allowed: bool,
}

impl GatewayAccessControl {
    fn new(auth_url: Option<String>, auth_token: Option<String>) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("failed to build reqwest client");
        Self {
            auth_url,
            auth_token,
            client,
            cache: Mutex::new(HashMap::new()),
        }
    }
}

impl AccessControl for GatewayAccessControl {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        let Some(auth_url) = &self.auth_url else {
            return Access::Allow;
        };

        let endpoint_id = request.endpoint_id();
        {
            let guard = self.cache.lock().expect("cache mutex poisoned");
            if let Some(expires_at) = guard.get(&endpoint_id) {
                if Instant::now() < *expires_at {
                    return Access::Allow;
                }
            }
        }

        let url = format!("{auth_url}?endpointId={endpoint_id}");
        let mut req = self.client.get(&url);
        if let Some(token) = &self.auth_token {
            req = req.header("X-Cetus-Relay-Token", token);
        }

        match req.send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<AllowResponse>().await {
                Ok(parsed) if parsed.allowed => {
                    let mut guard = self.cache.lock().expect("cache mutex poisoned");
                    guard.insert(endpoint_id, Instant::now() + ALLOW_CACHE_TTL);
                    Access::Allow
                }
                Ok(_) => Access::Deny {
                    reason: Some("endpoint_not_authorized".into()),
                },
                Err(err) => {
                    warn!(?err, %endpoint_id, "invalid Gateway allowlist JSON");
                    Access::Deny {
                        reason: Some("auth_check_invalid".into()),
                    }
                }
            },
            Ok(resp) => {
                warn!(status = %resp.status(), %endpoint_id, "Gateway denied relay endpoint");
                Access::Deny {
                    reason: Some("endpoint_not_authorized".into()),
                }
            }
            Err(err) => {
                warn!(?err, %endpoint_id, "Gateway allowlist unreachable; fail-closed");
                Access::Deny {
                    reason: Some("auth_service_unavailable".into()),
                }
            }
        }
    }
}

async fn build_quic_tls_config(
    cert_file: Option<PathBuf>,
    key_file: Option<PathBuf>,
) -> Result<rustls::ServerConfig> {
    let provider = iroh_relay::tls::default_provider();
    if let (Some(cert_path), Some(key_path)) = (cert_file, key_file) {
        info!(
            cert = %cert_path.display(),
            key = %key_path.display(),
            "loading reloading TLS certificate for QAD UDP listener"
        );
        let resolver = reloading_resolver(
            &provider,
            cert_path,
            key_path,
            iroh_relay::server::DEFAULT_CERT_RELOAD_INTERVAL,
        )
        .await
        .context("failed to initialize reloading QAD TLS cert resolver")?;
        let mut cfg = rustls::ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])?
            .with_no_client_auth()
            .with_cert_resolver(resolver);
        cfg.alpn_protocols = vec![iroh_relay::quic::ALPN_QUIC_ADDR_DISC.to_vec()];
        return Ok(cfg);
    }

    warn!("CETUS_RELAY_QUIC_CERT_FILE/KEY_FILE not set; generating ephemeral self-signed cert for QAD (dev only)");
    let certified = rcgen::generate_simple_self_signed(vec!["localhost".to_string()])?;
    let cert_der = rustls::pki_types::CertificateDer::from(certified.cert.der().to_vec());
    let key_der = rustls::pki_types::PrivateKeyDer::try_from(certified.key_pair.serialize_der())
        .map_err(|e| anyhow::anyhow!("private key conversion failed: {e}"))?;
    let mut cfg = rustls::ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_no_client_auth()
        .with_single_cert(vec![cert_der], key_der)?;
    cfg.alpn_protocols = vec![iroh_relay::quic::ALPN_QUIC_ADDR_DISC.to_vec()];
    Ok(cfg)
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let http_bind: SocketAddr = env::var("CETUS_RELAY_HTTP_BIND")
        .unwrap_or_else(|_| "127.0.0.1:3340".into())
        .parse()
        .context("invalid CETUS_RELAY_HTTP_BIND")?;

    let quic_bind_raw = env::var("CETUS_RELAY_QUIC_BIND").unwrap_or_else(|_| "0.0.0.0:7842".into());
    let quic_bind: Option<SocketAddr> = if quic_bind_raw.trim().is_empty() {
        None
    } else {
        Some(quic_bind_raw.parse().context("invalid CETUS_RELAY_QUIC_BIND")?)
    };

    let auth_url = env::var("CETUS_RELAY_AUTH_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let auth_token = env::var("CETUS_RELAY_AUTH_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let cert_file = env::var("CETUS_RELAY_QUIC_CERT_FILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    let key_file = env::var("CETUS_RELAY_QUIC_KEY_FILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);

    let mut relay = RelayConfig::new(http_bind);
    relay.access = Arc::new(GatewayAccessControl::new(auth_url.clone(), auth_token));

    let quic = match quic_bind {
        Some(addr) => {
            let tls_cfg = build_quic_tls_config(cert_file, key_file).await?;
            let mut q = QuicConfig::new(addr);
            q.server_config = Some(tls_cfg);
            Some(q)
        }
        None => None,
    };

    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    config.quic = quic;

    let server = Server::spawn(config)
        .await
        .context("failed to spawn cetus-iroh-relay")?;

    info!(
        %http_bind,
        quic_bind = ?quic_bind,
        auth_enabled = auth_url.is_some(),
        "cetus-iroh-relay listening"
    );

    tokio::signal::ctrl_c().await?;
    info!("shutting down cetus-iroh-relay");
    server.shutdown().await?;
    Ok(())
}
