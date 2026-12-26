/** The app-local network node is independent of bridge pairing and phone permissions. */
export type TailnetState = "stopped" | "starting" | "needs_login" | "needs_approval" | "running" | "error";

/** One Tailscale discovery reply. No public endpoint, peer identity or relay details. */
export type TailnetPath = { path: "direct" | "derp" | "peer-relay"; latencyMs: number } | { path: "unknown" };
export type TailnetProbe = () => Promise<TailnetPath>;

export interface TailnetSnapshot {
  state: TailnetState;
  /** True only when tsnet reports Self.Online while BackendState is Running. */
  online?: boolean;
  /** Whitelisted backend state label from Go tsnet (diagnostics only). */
  backendState?: string;
  /** Changes whenever native routes and their pooled connections must be retired. */
  generation: number;
  /** Ephemeral browser authorization URL; never persist or include in diagnostics. */
  authUrl?: string;
  tailscaleDeviceId?: string;
  hostname?: string;
}

/**
 * The managed App only starts the platform-issued node with a one-time auth key;
 * interactive login and local credential deletion were part of the removed
 * independent-bridge flow.
 */
export interface TailnetRuntime {
  status(): Promise<TailnetSnapshot>;
  start(): Promise<TailnetSnapshot>;
  restart?(): Promise<TailnetSnapshot>;
  startWithAuthKey(authKey: string, hostname: string): Promise<TailnetSnapshot>;
  /** Release pooled connections without deleting the node state directory. */
  stop(): Promise<TailnetSnapshot>;
}
