/**
 * Runtime dependency container injected into the UI/store by the app bootstrap
 * (`apps/mobile/src/bootstrap.ts`, owned by the Lead).
 *
 * The UI never constructs transports, crypto or protocol clients itself: it
 * only talks to the contracts in `src/contracts/**` through this container, so
 * the same store can run against the real mobile/v1 client or the fake client
 * used by unit tests.
 */
import type { AppClient, ClientEvents, PairingApi } from "../contracts/client.ts";
import type { ChatReducer } from "../contracts/chat.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { HostStore } from "../contracts/host.ts";
import type { KeyValueStore } from "../contracts/storage.ts";

/** Creates the per-session reducer (contracts/chat.ts). Implemented by src/chat. */
export type ChatReducerFactory = (sessionId: string) => ChatReducer;

export interface SelfTestStep {
  id: string;
  label: string;
  status: "pass" | "fail" | "skip";
  detail?: string;
}

/**
 * Bootstrap-owned richer self test (R1-R7) shape agreed with the Lead:
 * `apps/mobile/src/selftest.ts` returns rows with uppercase status; the store
 * normalises them into SelfTestStep for display and logs them with `[selftest]`.
 */
export interface SelfTestOptions {
  /** Pairing URI for the scripted pairing scenarios (revoke/dual-host). */
  pairUri?: string;
  mode?: "basic" | "reconnect" | "revoke" | "dual-host";
  /** Second pairing URI for the dual-host scenario. */
  uri2?: string;
  /** Marker word the model is asked to echo (selftest.ts AcceptanceOptions). */
  marker?: string;
  /** Per-step wait budget for the acceptance self test. */
  timeoutMs?: number;
}

export interface RunSelfTestRow {
  id: string;
  status: "PASS" | "FAIL" | "SKIP";
  detail: string;
}

export type RunSelfTestFn = (options?: SelfTestOptions) => Promise<RunSelfTestRow[]>;

export interface AppDependencies {
  client: AppClient;
  hostStore: HostStore;
  pairing: PairingApi;
  crypto: DeviceCrypto;
  createChatReducer: ChatReducerFactory;
  settingsStore: KeyValueStore;
  /**
   * Fan-out registration for ClientEvents (bootstrap provides it so the UI
   * store, the self-test harness and diagnostics can all observe frames).
   * Returns an unsubscribe function.
   */
  subscribeClientEvents(handlers: Partial<ClientEvents>): () => void;
  /** Optional advanced self test provided by the bootstrap (Settings button). */
  runSelfTest?: RunSelfTestFn;
  /** Display-only version strings. */
  appVersion?: string;
  platform?: string;
}

export type {
  AppClient,
  ChatReducer,
  ClientEvents,
  DeviceCrypto,
  HostStore,
  KeyValueStore,
  PairingApi,
};
