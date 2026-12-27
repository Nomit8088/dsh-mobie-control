/** Shared bridge types and deployment constants. */
export const BRIDGE_VERSION = "2.0.0";
export const PLUGIN_NAME = "dsh-mobile-bridge";

export interface KnowledgeRepository {
  readonly accountId: string;
  readonly nodeId: string;
  readonly hostId: string;
  readonly grantEpoch: number;
  readonly botId: string;
  readonly spaceId: string;
  readonly libraryId: string;
  readonly root: string;
  readonly remoteUrl: string;
  readonly branch: string;
  readonly notesSubdir?: string;
  readonly authorizationEnv?: string;
  readonly allowWrite?: boolean;
  readonly allowPull?: boolean;
}

export interface BridgeConfig {
  /** Concrete local address to bind; defaults to a local Tailscale IP. */
  host?: string;
  /** TLS listener port (default 3780). */
  port?: number;
  /** Display name advertised in challenge/hello_ok. */
  hostName?: string;
  /** Directory holding bridge-state.json; defaults to $DSH_HOME/mobile-bridge. */
  dataDir?: string;
  /** Admin listener address; loopback only by default. */
  adminHost?: string;
  /** Admin listener port (default 3781). */
  adminPort?: number;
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
  /**
   * Trusted platform HTTPS origin (`https://platform.example.com`). The only
   * source the platform signing keyset is bootstrapped from. The platform
   * business plane is enabled only when both this and `platformId` are set.
   */
  platformOrigin?: string;
  /** Platform id the trusted keyset is bound to (audience/issuer check). */
  platformId?: string;
  /** Optional Tailnet DNS name for the Bot DSH endpoint. */
  botDshTailnetHost?: string;
  /** Dedicated operator-provisioned checkouts. Neither pairing nor a dispatch lease adds a repository. */
  knowledgeRepositories?: readonly KnowledgeRepository[];
  /** Separate fixed-owner opt-in. A Bot lease alone never grants personal control. */
  personalBot?: {
    accountId: string; nodeId: string; hostId: string; grantEpoch: number; botId: string;
    projectRoot: string; worktreeRoot: string; hostApprovalRequired: boolean;
  };
  /** Offer CET-055 `dispatch/config-v1` negotiation to authorized nodes on `/mobile/bot-v1` (default true). */
  dispatchConfigEnabled?: boolean;
  /** When true, require paired `bot-dsh-config-lease` and block bare leases / legacy writes locally (default false). */
  dispatchConfigMandatory?: boolean;
  /** Run the platform control poll loop even before a mobile/v3 connection. */
  platformControlEnabled?: boolean;
  /** Opt in to sending independently delivered live alerts to this same platform. */
  platformPushEnabled?: boolean;
  /** Explicit opt-in. Existing local allowlist of pinned roots and projects. */
  platformEnvironmentFile?: string;
  /** Explicit opt-in. Read-only setup previews only; approved runs are never executed by this build. */
  platformEnvironmentSetupPreview?: boolean;
  /** Explicit opt-in. Existing absolute managed root outside every DSH discovery directory. */
  platformSkillRoot?: string;
  /** Explicit opt-in. Watches only `platformSkillRoot/workspace` and uploads changed copies as candidates. */
  platformSkillEditEnabled?: boolean;
  /**
   * Personal library mode, default off. `userRoot` is the operator's existing DSH user skill root (a link or junction is
   * resolved once at start). Requires `platformSkillRoot` for private state; the two real paths must not contain each other.
   */
  platformSkillLibrary?: { enabled?: boolean; userRoot?: string; missingThreshold?: { count?: number; ratio?: number } };
  /** Opt in to observing the mounted same-package provider for this existing history root. */
  platformProviderEnabled?: boolean;
  platformHistoryRoot?: string;
  /** Operator-managed NAS resource IDs and absolute read-only mount directories. */
  platformNasRoots?: Record<string, string>;
  /** Opt in to exposing `/mobile/bot-v2` task discovery (default false; mutually exclusive with ordinary `/mobile/bot-v1` per D2). */
  platformTaskDiscoveryEnabled?: boolean;
  /** Opt in to enabling Plan 1 managed task execution on `/mobile/bot-v2` via CordisTaskHost (default false; mutually exclusive with ordinary `/mobile/bot-v1` per D2). */
  platformTaskWritesEnabled?: boolean;
  /**
   * Opt in to read-only declared-deliverable export (`task/export/list`, `task/export/chunk`) on `/mobile/bot-v2`
   * (default false). Takes effect only with task discovery or writes enabled and a usable host `fs` service.
   */
  platformTaskExportsEnabled?: boolean;
  /** Allow exclusive mobile/v3 connections to preview host loopback dev servers (default true). */
  devPreviewEnabled?: boolean;
  /** Optional allowed port list / ranges (e.g. "3000-3999,5173"); hard-denied ports remain blocked. */
  devPreviewAllowedPorts?: string | readonly number[];
  /** Optional extra blocked loopback ports. */
  devPreviewBlockedPorts?: string | readonly number[];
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
