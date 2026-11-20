/** The app-local network node is independent of bridge pairing and phone permissions. */
export type TailnetState = "stopped" | "starting" | "needs_login" | "needs_approval" | "running" | "error";

export interface TailnetSnapshot {
  state: TailnetState;
  /** Changes whenever native routes and their pooled connections must be retired. */
  generation: number;
  /** Ephemeral browser authorization URL; never persist or include in diagnostics. */
  authUrl?: string;
  tailscaleDeviceId?: string;
  hostname?: string;
}

export interface TailnetRuntime {
  status(): Promise<TailnetSnapshot>;
  start(): Promise<TailnetSnapshot>;
  startWithAuthKey(authKey: string, hostname: string): Promise<TailnetSnapshot>;
  login(): Promise<TailnetSnapshot>;
  /** Persist a manual pause without deleting either network credentials or bridge pairing. */
  stop(): Promise<TailnetSnapshot>;
  /** Remove local network credentials. Control-plane device removal remains separate. */
  logout(): Promise<TailnetSnapshot>;
}
