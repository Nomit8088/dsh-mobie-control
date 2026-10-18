/** Shared bridge types and deployment constants. */
export const BRIDGE_VERSION = "0.1.0";
export const PLUGIN_NAME = "dsh-mobile-bridge";

export interface BridgeConfig {
  /** Concrete local address to bind; defaults to the first non-internal IPv4. */
  host?: string;
  /** TLS listener port (default 3780). */
  port?: number;
  /** Display name advertised in challenge/hello_ok and the QR payload. */
  hostName?: string;
  /** Directory holding bridge-state.json; defaults to $DSH_HOME/mobile-bridge. */
  dataDir?: string;
  /** Admin listener address; loopback only by default. */
  adminHost?: string;
  /** Admin listener port (default 3781). */
  adminPort?: number;
  /** Pairing code lifetime; defaults to 60s. */
  pairTtlMs?: number;
  /** Message window used for session subscribe/history. */
  maxMessages?: number;
  /** Per-message outbound backpressure budget. */
  outboundMaxBytes?: number;
  /** DSH version reported in host descriptors; defaults to DSH_VERSION env or "unknown". */
  dshVersion?: string;
}

export interface TlsMaterial {
  certPem: string;
  keyPem: string;
  spkiFingerprint: string;
  createdAt: number;
  hostName: string;
}

export interface HostDescriptor {
  hostId: string;
  name: string;
  platform: string;
  dshVersion: string;
  bridgeVersion: string;
}

export interface PairingCodeInfo {
  code: string;
  expiresAt: number;
  pairingUri: string;
}
