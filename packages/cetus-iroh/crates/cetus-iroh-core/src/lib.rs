//! Core iroh QUIC P2P transport for Cetus (App, Bridge, Mac Daemon, Bot Runtime).
//!
//! Replaces embedded Tailscale (`cetus-tailnet-go`) with native QUIC + UDP hole punching
//! + self-hosted domestic `iroh-relay` fallback, exporting RFC 5705 TLS channel bindings
//! so upper layers can complete mutual Ed25519 authentication in 1 RTT.

use std::{
    collections::HashMap,
    fs,
    net::SocketAddr,
    path::{Path, PathBuf},
    str::FromStr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayUrl, SecretKey,
    endpoint::{Connection, IdleTimeout, QuicTransportConfig, presets},
};
use iroh_relay::{RelayConfig, RelayQuicConfig};
use n0_future::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

/// Business RPC + 1-RTT handshake + bootstrap ALPN.
pub const ALPN_MOBILE_V4: &[u8] = b"cetus/mobile/v4";
/// Mac Computer Daemon screen stream + control ALPN.
pub const ALPN_COMPUTER_V1: &[u8] = b"cetus/computer/v1";
/// Bot Runtime -> DSH Bridge dispatch ALPN.
pub const ALPN_BOT_DSH_V1: &[u8] = b"cetus/bot-dsh/v1";

/// RFC 5705 exporter label binding upper-layer Ed25519 proofs to this exact QUIC session.
pub const CHANNEL_BINDING_LABEL: &[u8] = b"cetus/v4/channel-binding";

pub const FRAME_TYPE_TEXT: u8 = 0x01;
pub const FRAME_TYPE_BINARY: u8 = 0x02;

/// Maximum single frame payload (2 MiB covers 1 MiB Bridge frames + screen JPEG frames).
pub const DEFAULT_MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const OUTBOUND_QUEUE_CAPACITY: usize = 256;
const DEFAULT_KEEPALIVE_SECS: u64 = 15;
const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 300;
const DEFAULT_CONNECT_TIMEOUT_SECS: u64 = 10;
const DEFAULT_QAD_PORT: u16 = 7842;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeConfig {
    /// Directory where persistent `iroh-secret.key` is stored (optional; ephemeral if None).
    pub state_dir: Option<String>,
    /// Optional hex-encoded 32-byte secret key override (takes precedence over state_dir).
    pub secret_key_hex: Option<String>,
    /// Custom self-hosted relay URL (e.g. `https://www.timonstack.cloud/iroh-relay`).
    /// When `None`, relay is disabled (direct LAN/loopback only).
    pub relay_url: Option<String>,
    /// QAD UDP port on the relay server (defaults to 7842).
    pub relay_quic_port: Option<u16>,
    /// Accepted ALPN protocols for incoming server connections (empty for client-only).
    #[serde(default)]
    pub alpns: Vec<String>,
    /// QUIC keepalive interval in seconds (default 15s; keeps carrier NAT pinhole open).
    pub keepalive_secs: Option<u64>,
    /// QUIC idle timeout in seconds (default 300s).
    pub idle_timeout_secs: Option<u64>,
    /// QUIC outbound connect + control bi-stream open timeout in seconds (default 10s).
    pub connect_timeout_secs: Option<u64>,
    /// Maximum single frame bytes (default 2 MiB).
    pub max_frame_bytes: Option<usize>,
    /// Local tests only: skip TLS certificate verification for self-signed test relays.
    #[serde(default)]
    pub insecure_skip_relay_cert_verify: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathSnapshot {
    /// `"direct"` | `"relay"` | `"unknown"`
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_addr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub conn_id: u64,
    pub remote_endpoint_id: String,
    pub alpn: String,
    /// Base64url-no-pad 32-byte RFC 5705 TLS channel binding token.
    pub tls_binding: String,
    pub path: PathSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum IrohEvent {
    #[serde(rename_all = "camelCase")]
    Incoming {
        conn_id: u64,
        remote_endpoint_id: String,
        alpn: String,
        tls_binding: String,
        path: PathSnapshot,
    },
    #[serde(rename_all = "camelCase")]
    Text { conn_id: u64, text: String },
    #[serde(rename_all = "camelCase")]
    Binary { conn_id: u64, data_b64: String },
    #[serde(rename_all = "camelCase")]
    PathChanged { conn_id: u64, path: PathSnapshot },
    #[serde(rename_all = "camelCase")]
    Closed {
        conn_id: u64,
        code: u32,
        reason: String,
    },
}

enum OutboundFrame {
    Text(String),
    Binary(Vec<u8>),
}

struct LiveConn {
    conn: Connection,
    tx: mpsc::Sender<OutboundFrame>,
    remote_endpoint_id: String,
    alpn: String,
    tls_binding: String,
}

pub type EventCallback = Arc<dyn Fn(IrohEvent) + Send + Sync + 'static>;

pub struct CetusIrohNode {
    endpoint: Endpoint,
    relay_url: Option<RelayUrl>,
    connect_timeout: Duration,
    max_frame_bytes: usize,
    next_conn_id: AtomicU64,
    conns: Arc<Mutex<HashMap<u64, LiveConn>>>,
    on_event: EventCallback,
}

impl CetusIrohNode {
    /// Start an iroh Endpoint using `presets::Minimal` (zero public n0 relays, zero Pkarr/DNS).
    pub async fn start(config: NodeConfig, on_event: EventCallback) -> Result<Arc<Self>> {
        let secret_key = resolve_secret_key(
            config.secret_key_hex.as_deref(),
            config.state_dir.as_deref(),
        )?;
        let mut builder = Endpoint::builder(presets::Minimal).secret_key(secret_key);

        if !config.alpns.is_empty() {
            builder = builder.alpns(config.alpns.iter().map(|a| a.as_bytes().to_vec()).collect());
        }

        let parsed_relay_url = match config.relay_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => {
                let url = RelayUrl::from_str(raw)
                    .with_context(|| format!("invalid relayUrl: {raw}"))?;
                let quic_port = config.relay_quic_port.unwrap_or(DEFAULT_QAD_PORT);
                let relay_cfg = RelayConfig::new(url.clone(), Some(RelayQuicConfig::new(quic_port)));
                builder = builder.relay_mode(RelayMode::Custom(RelayMap::from(relay_cfg)));
                Some(url)
            }
            None => {
                builder = builder.relay_mode(RelayMode::Disabled);
                None
            }
        };

        let keepalive = Duration::from_secs(config.keepalive_secs.unwrap_or(DEFAULT_KEEPALIVE_SECS));
        let idle = Duration::from_secs(config.idle_timeout_secs.unwrap_or(DEFAULT_IDLE_TIMEOUT_SECS));
        let idle_timeout = IdleTimeout::try_from(idle).context("invalid idle timeout")?;
        let transport = QuicTransportConfig::builder()
            .keep_alive_interval(keepalive)
            .max_idle_timeout(Some(idle_timeout))
            .build();
        builder = builder.transport_config(transport);

        let endpoint = builder.bind().await.context("failed to bind iroh endpoint")?;
        let connect_timeout = Duration::from_secs(
            config
                .connect_timeout_secs
                .unwrap_or(DEFAULT_CONNECT_TIMEOUT_SECS)
                .max(1),
        );
        let max_frame_bytes = config.max_frame_bytes.unwrap_or(DEFAULT_MAX_FRAME_BYTES);
        let node = Arc::new(Self {
            endpoint,
            relay_url: parsed_relay_url,
            connect_timeout,
            max_frame_bytes,
            next_conn_id: AtomicU64::new(1),
            conns: Arc::new(Mutex::new(HashMap::new())),
            on_event,
        });

        info!(
            endpoint_id = %node.endpoint.id(),
            has_relay = node.relay_url.is_some(),
            "cetus-iroh endpoint bound"
        );

        if !config.alpns.is_empty() {
            let accept_node = Arc::clone(&node);
            tokio::spawn(async move {
                accept_node.accept_loop().await;
            });
        }

        Ok(node)
    }

    pub fn endpoint_id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Wait briefly until relay/direct address is ready (best effort).
    pub async fn wait_online(&self, timeout_ms: u64) {
        let _ = tokio::time::timeout(Duration::from_millis(timeout_ms), self.endpoint.online()).await;
    }

    /// Current bound IP socket addresses (useful for local direct dialing & tests).
    pub fn local_addrs(&self) -> Vec<String> {
        self.endpoint
            .addr()
            .ip_addrs()
            .map(|a| a.to_string())
            .collect()
    }

    /// Dial a remote EndpointId directly over QUIC (racing direct UDP + configured domestic Relay).
    pub async fn connect(
        self: &Arc<Self>,
        remote_endpoint_id: &str,
        alpn: &str,
        relay_url_override: Option<&str>,
        direct_addrs: Vec<String>,
    ) -> Result<ConnectionInfo> {
        let target_id = EndpointId::from_str(remote_endpoint_id.trim())
            .with_context(|| format!("invalid remote endpointId: {remote_endpoint_id}"))?;
        let mut addr = EndpointAddr::new(target_id);

        if let Some(raw) = relay_url_override.map(str::trim).filter(|s| !s.is_empty()) {
            let url = RelayUrl::from_str(raw).with_context(|| format!("invalid relayUrl: {raw}"))?;
            addr = addr.with_relay_url(url);
        } else if let Some(url) = &self.relay_url {
            addr = addr.with_relay_url(url.clone());
        }

        for raw_addr in direct_addrs {
            if let Ok(sock) = raw_addr.parse::<SocketAddr>() {
                addr = addr.with_ip_addr(sock);
            }
        }

        let timeout = self.connect_timeout;
        let (conn, send, recv) = tokio::time::timeout(timeout, async {
            let conn = self
                .endpoint
                .connect(addr, alpn.as_bytes())
                .await
                .context("iroh QUIC connect failed")?;
            let (send, recv) = conn
                .open_bi()
                .await
                .context("failed to open QUIC control bi-stream")?;
            Ok::<_, anyhow::Error>((conn, send, recv))
        })
        .await
        .map_err(|_| anyhow!("iroh QUIC connect timed out after {}ms", timeout.as_millis()))??;

        self.register_connection(conn, send, recv, alpn.to_string(), false)
    }

    pub fn send_text(&self, conn_id: u64, text: String) -> Result<()> {
        if text.len() > self.max_frame_bytes {
            bail!("frame exceeds max_frame_bytes ({})", self.max_frame_bytes);
        }
        let tx = {
            let guard = self.conns.lock().expect("conns mutex poisoned");
            guard
                .get(&conn_id)
                .map(|c| c.tx.clone())
                .ok_or_else(|| anyhow!("unknown conn_id {conn_id}"))?
        };
        tx.try_send(OutboundFrame::Text(text))
            .map_err(|_| anyhow!("outbound queue full or connection closed"))
    }

    pub fn send_binary(&self, conn_id: u64, data: Vec<u8>) -> Result<()> {
        if data.len() > self.max_frame_bytes {
            bail!("frame exceeds max_frame_bytes ({})", self.max_frame_bytes);
        }
        let tx = {
            let guard = self.conns.lock().expect("conns mutex poisoned");
            guard
                .get(&conn_id)
                .map(|c| c.tx.clone())
                .ok_or_else(|| anyhow!("unknown conn_id {conn_id}"))?
        };
        tx.try_send(OutboundFrame::Binary(data))
            .map_err(|_| anyhow!("outbound queue full or connection closed"))
    }

    pub fn close_connection(&self, conn_id: u64, code: u32, reason: &str) {
        let removed = {
            let mut guard = self.conns.lock().expect("conns mutex poisoned");
            guard.remove(&conn_id)
        };
        if let Some(live) = removed {
            live.conn.close(code.into(), reason.as_bytes());
        }
    }

    pub fn probe_path(&self, conn_id: u64) -> PathSnapshot {
        let guard = self.conns.lock().expect("conns mutex poisoned");
        match guard.get(&conn_id) {
            Some(live) => snapshot_path(&live.conn),
            None => PathSnapshot {
                path: "unknown".into(),
                rtt_ms: None,
                remote_addr: None,
            },
        }
    }

    pub fn connection_info(&self, conn_id: u64) -> Option<ConnectionInfo> {
        let guard = self.conns.lock().expect("conns mutex poisoned");
        guard.get(&conn_id).map(|live| ConnectionInfo {
            conn_id,
            remote_endpoint_id: live.remote_endpoint_id.clone(),
            alpn: live.alpn.clone(),
            tls_binding: live.tls_binding.clone(),
            path: snapshot_path(&live.conn),
        })
    }

    /// Notify iroh that the host network interface changed (e.g. Wi-Fi <-> 5G).
    /// Existing QUIC connections migrate automatically without tearing down streams!
    pub async fn network_changed(&self) {
        debug!("notifying iroh endpoint of network change");
        self.endpoint.network_change().await;
    }

    pub async fn shutdown(&self) {
        let all: Vec<LiveConn> = {
            let mut guard = self.conns.lock().expect("conns mutex poisoned");
            guard.drain().map(|(_, v)| v).collect()
        };
        for live in all {
            live.conn.close(0u32.into(), b"shutdown");
        }
        self.endpoint.close().await;
    }

    async fn accept_loop(self: Arc<Self>) {
        while let Some(incoming) = self.endpoint.accept().await {
            let node = Arc::clone(&self);
            tokio::spawn(async move {
                let conn = match incoming.await {
                    Ok(c) => c,
                    Err(err) => {
                        warn!(?err, "incoming QUIC handshake failed");
                        return;
                    }
                };
                let alpn = String::from_utf8_lossy(conn.alpn()).to_string();
                let (send, recv) = match conn.accept_bi().await {
                    Ok(pair) => pair,
                    Err(err) => {
                        warn!(?err, "failed to accept control bi-stream");
                        conn.close(1u32.into(), b"no_control_stream");
                        return;
                    }
                };
                if let Err(err) = node.register_connection(conn, send, recv, alpn, true) {
                    warn!(?err, "failed to register incoming connection");
                }
            });
        }
    }

    fn register_connection(
        self: &Arc<Self>,
        conn: Connection,
        mut send: iroh::endpoint::SendStream,
        mut recv: iroh::endpoint::RecvStream,
        alpn: String,
        emit_incoming: bool,
    ) -> Result<ConnectionInfo> {
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        let remote_endpoint_id = conn.remote_id().to_string();
        let tls_binding = export_channel_binding(&conn, &alpn)?;
        let path = snapshot_path(&conn);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(OUTBOUND_QUEUE_CAPACITY);

        let info = ConnectionInfo {
            conn_id,
            remote_endpoint_id: remote_endpoint_id.clone(),
            alpn: alpn.clone(),
            tls_binding: tls_binding.clone(),
            path: path.clone(),
        };

        {
            let mut guard = self.conns.lock().expect("conns mutex poisoned");
            guard.insert(
                conn_id,
                LiveConn {
                    conn: conn.clone(),
                    tx,
                    remote_endpoint_id: remote_endpoint_id.clone(),
                    alpn: alpn.clone(),
                    tls_binding: tls_binding.clone(),
                },
            );
        }

        if emit_incoming {
            (self.on_event)(IrohEvent::Incoming {
                conn_id,
                remote_endpoint_id,
                alpn,
                tls_binding,
                path,
            });
        }

        // Writer task
        let conn_for_write = conn.clone();
        tokio::spawn(async move {
            let mut header = [0u8; 5];
            while let Some(frame) = rx.recv().await {
                let (kind, payload): (u8, &[u8]) = match &frame {
                    OutboundFrame::Text(t) => (FRAME_TYPE_TEXT, t.as_bytes()),
                    OutboundFrame::Binary(b) => (FRAME_TYPE_BINARY, b.as_slice()),
                };
                let len = payload.len() as u32;
                header[..4].copy_from_slice(&len.to_be_bytes());
                header[4] = kind;
                if send.write_all(&header).await.is_err() || send.write_all(payload).await.is_err() {
                    break;
                }
            }
            let _ = send.finish();
            drop(conn_for_write);
        });

        // Path change observer task (reports relay <-> direct upgrades in real time)
        let conn_for_paths = conn.clone();
        let on_event_paths = Arc::clone(&self.on_event);
        tokio::spawn(async move {
            let mut last = snapshot_path(&conn_for_paths);
            let mut stream = conn_for_paths.paths_stream();
            while let Some(_paths) = stream.next().await {
                let next = snapshot_path(&conn_for_paths);
                if next.path != last.path {
                    last = next.clone();
                    (on_event_paths)(IrohEvent::PathChanged {
                        conn_id,
                        path: next,
                    });
                }
            }
        });

        // Reader task
        let conns_for_read = Arc::clone(&self.conns);
        let on_event_read = Arc::clone(&self.on_event);
        let max_frame_bytes = self.max_frame_bytes;
        let conn_for_read = conn;
        tokio::spawn(async move {
            let mut header = [0u8; 5];
            let (close_code, close_reason) = loop {
                if let Err(err) = recv.read_exact(&mut header).await {
                    break (0u32, err.to_string());
                }
                let len = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
                let kind = header[4];
                if len > max_frame_bytes {
                    conn_for_read.close(1009u32.into(), b"frame_too_large");
                    break (1009u32, "frame_too_large".into());
                }
                let mut payload = vec![0u8; len];
                if len > 0 {
                    if let Err(err) = recv.read_exact(&mut payload).await {
                        break (0u32, err.to_string());
                    }
                }
                match kind {
                    FRAME_TYPE_TEXT => match String::from_utf8(payload) {
                        Ok(text) => (on_event_read)(IrohEvent::Text { conn_id, text }),
                        Err(_) => {
                            conn_for_read.close(1007u32.into(), b"invalid_utf8");
                            break (1007u32, "invalid_utf8".into());
                        }
                    },
                    FRAME_TYPE_BINARY => {
                        let data_b64 = URL_SAFE_NO_PAD.encode(&payload);
                        (on_event_read)(IrohEvent::Binary { conn_id, data_b64 });
                    }
                    _ => {
                        conn_for_read.close(1002u32.into(), b"unknown_frame_type");
                        break (1002u32, "unknown_frame_type".into());
                    }
                }
            };

            {
                let mut guard = conns_for_read.lock().expect("conns mutex poisoned");
                guard.remove(&conn_id);
            }
            (on_event_read)(IrohEvent::Closed {
                conn_id,
                code: close_code,
                reason: close_reason,
            });
        });

        Ok(info)
    }
}

fn export_channel_binding(conn: &Connection, alpn: &str) -> Result<String> {
    let mut out = [0u8; 32];
    conn.export_keying_material(&mut out, CHANNEL_BINDING_LABEL, alpn.as_bytes())
        .map_err(|e| anyhow!("export_keying_material failed: {e:?}"))?;
    Ok(URL_SAFE_NO_PAD.encode(out))
}

fn snapshot_path(conn: &Connection) -> PathSnapshot {
    let paths = conn.paths();
    let selected = paths
        .iter()
        .find(|p| p.is_selected())
        .or_else(|| paths.iter().find(|p| p.is_ip()))
        .or_else(|| paths.iter().next());

    match selected {
        Some(p) => {
            let kind = if p.is_ip() {
                "direct"
            } else if p.is_relay() {
                "relay"
            } else {
                "unknown"
            };
            let rtt_ms = Some(p.rtt().as_millis().min(u32::MAX as u128) as u32);
            let remote_addr = Some(format!("{:?}", p.remote_addr()));
            PathSnapshot {
                path: kind.to_string(),
                rtt_ms,
                remote_addr,
            }
        }
        None => PathSnapshot {
            path: "unknown".to_string(),
            rtt_ms: None,
            remote_addr: None,
        },
    }
}

fn resolve_secret_key(hex_override: Option<&str>, state_dir: Option<&str>) -> Result<SecretKey> {
    if let Some(hex) = hex_override.map(str::trim).filter(|s| !s.is_empty()) {
        let bytes = data_encoding::HEXLOWER_PERMISSIVE
            .decode(hex.as_bytes())
            .context("invalid secret_key_hex")?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| anyhow!("secret_key_hex must decode to 32 bytes"))?;
        return Ok(SecretKey::from_bytes(&arr));
    }

    if let Some(dir) = state_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let dir_path = PathBuf::from(dir);
        fs::create_dir_all(&dir_path)
            .with_context(|| format!("failed to create state_dir {}", dir_path.display()))?;
        let key_path = dir_path.join("iroh-secret.key");
        if key_path.exists() {
            let raw = fs::read_to_string(&key_path)
                .with_context(|| format!("failed to read {}", key_path.display()))?;
            let bytes = data_encoding::HEXLOWER_PERMISSIVE
                .decode(raw.trim().as_bytes())
                .context("corrupt iroh-secret.key")?;
            let arr: [u8; 32] = bytes
                .try_into()
                .map_err(|_| anyhow!("iroh-secret.key must be 32 bytes"))?;
            return Ok(SecretKey::from_bytes(&arr));
        }
        let key = SecretKey::generate();
        let hex = data_encoding::HEXLOWER.encode(&key.to_bytes());
        write_private_key(&key_path, &hex)?;
        return Ok(key);
    }

    Ok(SecretKey::generate())
}

fn write_private_key(path: &Path, content: &str) -> Result<()> {
    let tmp = path.with_extension("key.tmp");
    fs::write(&tmp, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    #[tokio::test]
    async fn direct_quic_connect_exports_matching_tls_binding_and_exchanges_frames() -> Result<()> {
        let (server_tx, mut server_rx) = mpsc::unbounded_channel();
        let (client_tx, mut client_rx) = mpsc::unbounded_channel();

        let server = CetusIrohNode::start(
            NodeConfig {
                state_dir: None,
                secret_key_hex: None,
                relay_url: None,
                relay_quic_port: None,
                alpns: vec![String::from_utf8_lossy(ALPN_MOBILE_V4).to_string()],
                keepalive_secs: Some(5),
                idle_timeout_secs: Some(30),
                connect_timeout_secs: Some(5),
                max_frame_bytes: None,
                insecure_skip_relay_cert_verify: false,
            },
            Arc::new(move |ev| {
                let _ = server_tx.send(ev);
            }),
        )
        .await?;

        let client = CetusIrohNode::start(
            NodeConfig {
                state_dir: None,
                secret_key_hex: None,
                relay_url: None,
                relay_quic_port: None,
                alpns: vec![],
                keepalive_secs: Some(5),
                idle_timeout_secs: Some(30),
                connect_timeout_secs: Some(5),
                max_frame_bytes: None,
                insecure_skip_relay_cert_verify: false,
            },
            Arc::new(move |ev| {
                let _ = client_tx.send(ev);
            }),
        )
        .await?;

        let addrs = server.local_addrs();
        assert!(!addrs.is_empty(), "server must bind at least one local address");

        let client_info = client
            .connect(
                &server.endpoint_id(),
                std::str::from_utf8(ALPN_MOBILE_V4)?,
                None,
                addrs,
            )
            .await?;

        // Send a frame immediately to force BiStream open on server side
        client.send_text(client_info.conn_id, r#"{"t":"v4/hello"}"#.into())?;

        // Server receives Incoming with identical tls_binding!
        let (server_conn_id, server_tls_binding) = loop {
            match tokio::time::timeout(Duration::from_secs(5), server_rx.recv()).await? {
                Some(IrohEvent::Incoming {
                    conn_id,
                    remote_endpoint_id,
                    tls_binding,
                    ..
                }) => {
                    assert_eq!(remote_endpoint_id, client.endpoint_id());
                    break (conn_id, tls_binding);
                }
                other => panic!("unexpected server event before Incoming: {other:?}"),
            }
        };

        assert_eq!(
            client_info.tls_binding, server_tls_binding,
            "RFC 5705 channel bindings MUST match identically on both ends"
        );
        assert_eq!(client_info.tls_binding.len(), 43);

        // Server reads client's v4/hello text frame
        match tokio::time::timeout(Duration::from_secs(5), server_rx.recv()).await? {
            Some(IrohEvent::Text { conn_id, text }) => {
                assert_eq!(conn_id, server_conn_id);
                assert_eq!(text, r#"{"t":"v4/hello"}"#);
            }
            other => panic!("expected Text frame on server, got {other:?}"),
        }

        // Server replies with v4/accepted
        server.send_text(server_conn_id, r#"{"t":"v4/accepted"}"#.into())?;
        loop {
            match tokio::time::timeout(Duration::from_secs(5), client_rx.recv()).await? {
                Some(IrohEvent::Text { conn_id, text }) => {
                    assert_eq!(conn_id, client_info.conn_id);
                    assert_eq!(text, r#"{"t":"v4/accepted"}"#);
                    break;
                }
                Some(IrohEvent::PathChanged { .. }) => continue,
                other => panic!("expected Text frame on client, got {other:?}"),
            }
        }

        let path = client.probe_path(client_info.conn_id);
        assert_eq!(path.path, "direct");

        client.shutdown().await;
        server.shutdown().await;
        Ok(())
    }

    #[tokio::test]
    async fn connect_times_out_for_unreachable_peer() -> Result<()> {
        let client = CetusIrohNode::start(
            NodeConfig {
                state_dir: None,
                secret_key_hex: None,
                relay_url: None,
                relay_quic_port: None,
                alpns: vec![],
                keepalive_secs: Some(5),
                idle_timeout_secs: Some(30),
                connect_timeout_secs: Some(1),
                max_frame_bytes: None,
                insecure_skip_relay_cert_verify: false,
            },
            Arc::new(|_| {}),
        )
        .await?;

        let unreachable = SecretKey::generate().public().to_string();
        let err = client
            .connect(
                &unreachable,
                std::str::from_utf8(ALPN_MOBILE_V4)?,
                None,
                vec!["127.0.0.1:9".into()],
            )
            .await
            .expect_err("unreachable peer must time out");
        assert!(
            err.to_string().contains("timed out") || err.to_string().contains("connect failed"),
            "unexpected error: {err:#}"
        );
        client.shutdown().await;
        Ok(())
    }
}
