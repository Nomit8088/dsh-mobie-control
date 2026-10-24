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
  /**
   * Byte budget for the OPENING session snapshot (docs/protocol.md §5.8.2).
   *
   * Separate from `outboundMaxBytes` on purpose: the frame ceiling is about what
   * the transport can carry, while this is about how long opening a session may
   * block. Defaults to {@link DEFAULT_SNAPSHOT_MAX_BYTES}; raise it for deep
   * history on a fast link, lower it on a slow one. The trimmed prefix is always
   * reachable through `session/history`.
   */
  snapshotMaxBytes?: number;
  /** DSH version reported in host descriptors; defaults to DSH_VERSION env or "unknown". */
  dshVersion?: string;
  /**
   * Fully qualified directory whose Workspace new phone sessions join by
   * default (docs/protocol.md §5.9.2). Omit to let phone sessions land in
   * "Ungrouped" unless the caller names a Workspace.
   */
  defaultWorkspacePath?: string;
  /**
   * Create `defaultWorkspacePath` (recursively) when it does not exist.
   * Default false: a missing directory fails the create with
   * `workspace/default-unavailable` instead of silently degrading.
   */
  ensureDefaultWorkspace?: boolean;
  /**
   * Register the write-capable device tools (`device_fs_write`) on the Host
   * `tools` runtime. Default false: fail-closed, so a profile that never opted
   * in cannot expose a phone-mutating tool. Read-only device tools register
   * regardless.
   */
  deviceWriteEnabled?: boolean;
  /** P3 self-hosted Gateway URL (e.g. wss://114.132.184.78:8443) */
  gatewayUrl?: string;
  /** P3 self-hosted Gateway SPKI pin (base64url) */
  gatewayPin?: string;
  /** Gateway worker credential */
  gatewayWorkerCredential?: string;
  /** One-time host-enroll join code (consumed on first successful uplink). */
  gatewayEnrollCode?: string;
  /** Enable outbound Gateway uplink connection */
  gatewayEnabled?: boolean;
}

export interface TlsMaterial {
  certPem: string;
  keyPem: string;
  spkiFingerprint: string;
  createdAt: number;
  hostName: string;
}

/**
 * A schemastery field marked `.volatile()` does not project as a plain value:
 * `Config({...})` yields `{ get() }` in its place so the Host can publish live
 * updates. Every shipped DSH plugin reads such a field as `config.x.get()`;
 * treating it as a value silently produces `[object Object]` where a number or
 * string was expected (a port that never binds, a name that never shows).
 */
interface VolatileAccessor<T> {
  get(): T;
}

function isVolatileAccessor<T>(value: unknown): value is VolatileAccessor<T> {
  return value !== null && typeof value === "object" && typeof (value as VolatileAccessor<T>).get === "function";
}

/** Read one config field, unwrapping a volatile accessor when present. */
export function readConfigField<T>(value: T | VolatileAccessor<T> | undefined): T | undefined {
  return isVolatileAccessor<T>(value) ? value.get() : (value as T | undefined);
}

/**
 * Snapshot a resolved Cordis Config into a plain {@link BridgeConfig}.
 *
 * The bridge intentionally snapshots: it binds a TLS listener, writes a host
 * identity and reads the window sizes once per start, so a changed value is a
 * restart, not a hot swap. The configuration page says so explicitly.
 */
export function plainBridgeConfig(config: BridgeConfig): BridgeConfig {
  const plain: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    const unwrapped = readConfigField(value as unknown);
    if (unwrapped !== undefined) plain[key] = unwrapped;
  }
  return plain as BridgeConfig;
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
