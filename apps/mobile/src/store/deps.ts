/**
 * Runtime dependency container injected into the UI/store by the app bootstrap
 * (`apps/mobile/src/bootstrap.ts`, owned by the Lead).
 *
 * The UI never constructs transports, crypto or protocol clients itself: it
 * only talks to the contracts in `src/contracts/**` through this container, so
 * the same store can run against the real mobile/v2 client or the fake client
 * used by unit tests.
 */
import type { DeviceControlApi } from "../contracts/device-control.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import type { AppClient, ClientEvents, PairingApi } from "../contracts/client.ts";
import type { ChatReducer } from "../contracts/chat.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { HostStore } from "../contracts/host.ts";
import type { DiagnosticsRuntime } from "../contracts/diagnostics.ts";
import type { NotificationRuntime } from "../contracts/notifications.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { ApkUpdateBridge, UpdateVerifier } from "../contracts/update.ts";
import type { DraftAttachment } from "../attachments/types.ts";
import type { DeliverableCache } from "../preview/cache.ts";
import type { DeviceToolState } from "../device/executor.ts";
import type { FileGrant } from "../device/file-policy.ts";
import type { ModelConfig, ModelSettings } from "../agent/models.ts";
import type { AgentEvent, AgentResult, ModelTurnRequest } from "../agent/loop.ts";
import type { AssistantConversation } from "../agent/conversation.ts";
import type { ChatDraftStore } from "./chat-drafts.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformBusinessStore } from "./platform-business.ts";
import type { PlatformNotificationRuntime } from "../native/platform-notification-runtime.ts";
import type { ConversationExportRuntime } from "../contracts/conversation-export.ts";
import type { SpeechInput } from "../contracts/speech.ts";
import type { TailnetRuntime } from "../contracts/tailnet.ts";

/** Independent phone grant plus platform and current-host authorization. */
export interface DeviceAuthorizationState extends DeviceToolState {
  platformState?: DeviceToolState["state"];
  localGranted?: boolean;
  bridgeState?: DeviceToolState["state"] | "offline";
}

/** Device tool administration surface for the settings UI (protocol §5.12). */
export interface DeviceToolsApi {
  /** Phone-local state intersected with OS permissions, plus the bridge report. */
  states(): Promise<DeviceAuthorizationState[]>;
  /** Await the system dialog and return its actual permission result. */
  ensurePermission(permission: string): Promise<boolean>;
  /** Persist one local tool grant and synchronize it to the current ready host. */
  grant(toolId: string, scope: string): Promise<void>;
  /** Drop grants for one tool (or all when toolId is omitted). */
  revoke(toolId?: string): Promise<void>;
  /** Re-report capabilities to the current host (after grant/permission change). */
  refresh(): Promise<void>;
  /** SAF folder grants (D2, 需求① 读写分离): pick/read/release persisted trees. */
  saf?: {
    /** SAF picker; null when cancelled. `writable=false` clips the WRITE bit. */
    pick(writable: boolean): Promise<FileGrant | null>;
    release(grantId: string): Promise<void>;
    grants(): Promise<FileGrant[]>;
  };
}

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
  /** Encrypted local text only; never replayed as operations after restart. */
  chatDrafts?: ChatDraftStore;
  /** Bounded metadata-only reading positions, isolated from composer contents. */
  chatReadingStore?: KeyValueStore;
  conversationExport?: ConversationExportRuntime;
  /** User-initiated phone system recognition; final text only populates the current draft. */
  speech?: SpeechInput;
  pluginClipboard?: PluginClipboard;
  /** App-local network node; network login never establishes bridge authority. */
  tailnet?: TailnetRuntime;
  /**
   * App-owned platform account (phase C items 16-18): independent platform network/account
   * login, phone registration, instance authorization and business-lease direct-connect
   * bootstrap over a single configured Serve origin. Absent when no platform origin is
   * configured (or in unit tests that do not exercise it). This is a SEPARATE account from the
   * DeepSeek assistant OAuth exposed via `localAssistant` — never conflate the two.
   */
  platformAccount?: PlatformAccountClient;
  platformOverlay?: PlatformOverlay;
  /** Settings-launched business state backed exclusively by a fresh accepted platform connection. */
  platformBusiness?: PlatformBusinessStore;
  /**
   * Platform-scoped notification runtime (item 19). Present only when the platform account is wired;
   * its durable retirement is driven by the account client's `onScopeRetired` hook on logout/switch.
   */
  platformNotifications?: PlatformNotificationRuntime;
  /**
   * Fan-out registration for ClientEvents (bootstrap provides it so the UI
   * store, the self-test harness and diagnostics can all observe frames).
   * Returns an unsubscribe function.
   */
  subscribeClientEvents(handlers: Partial<ClientEvents>): () => void;
  /** Optional advanced self test provided by the bootstrap (Settings button). */
  runSelfTest?: RunSelfTestFn;
  /**
   * Read the raw bytes of a picked attachment for `uploadAttachment`.
   * Bootstrap binds this to expo-file-system (`new File(uri).bytes()`); unit
   * tests inject a fake. Absent => attachment sending is reported as
   * unavailable instead of silently dropping the draft.
   */
  readAttachmentBytes?: (draft: DraftAttachment) => Promise<Uint8Array>;
  /**
   * Deliverable preview support (protocol §5.11 / S16): the LRU byte cache and
   * its key hash. Absent in unit tests; the preview screen then reports
   * "unavailable" instead of silently doing nothing.
   */
  deliverablePreview?: {
    cache: DeliverableCache;
    cacheKey: (material: string) => Promise<string>;
  };
  /**
   * Device tool administration (protocol §5.12). Absent in unit tests; the
   * settings section hides itself instead of showing dead buttons.
   */
  deviceTools?: DeviceToolsApi;
  /** Phone-owned v2 administration. UI never constructs a second policy engine. */
  deviceControl?: DeviceControlApi;
  /** Optional phone notification and background-connection supervisor. */
  notifications?: NotificationRuntime;
  /** Phone-local metadata preview/export; never a model or host tool. */
  diagnostics?: DiagnosticsRuntime;
  createSessionDiagnostics?: () => DiagnosticsRuntime;
  /**
   * On-device assistant (需求③, D3): T0 offline skills + T2 cloud loop over
   * the same skill table. Absent in unit tests.
   */
  localAssistant?: {
    /** T0 offline routing (no model, no host). */
    matchOffline(input: string): { skillId: string; title: string; summary: string; risk: string; policyManaged?: boolean; args: Record<string, unknown> } | null;
    /** Execute one T0 skill directly (confirmation handled by the UI). */
    runSkill(skillId: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
    conversation?: {
      load(): Promise<AssistantConversation>;
      save(value: AssistantConversation): Promise<void>;
      clear(): Promise<void>;
    };
    /** Stop the trusted logical task, including any waiting permission/continuation. */
    cancel?(reason?: string): Promise<void>;
    hasPending?(): boolean | Promise<boolean>;
    /** Notification only: bootstrap resumes the original owner and persists history.
     * UI reloads conversation; it never creates a user input or resumes by session. */
    subscribeResume?(listener: (context: { taskId: string; generation: number; originInputId: string; reason: string }) => void): () => void;
    /** Secret-free projection of the selected model and account session. */
    getModelSettings(): Promise<ModelSettings & { signedIn: boolean }>;
    saveModelSettings(config: ModelConfig, apiKey?: string): Promise<void>;
    signIn(onProgress?: (phase: import("../agent/account.ts").AccountLoginPhase) => void): Promise<void>;
    cancelSignIn(): Promise<void>;
    signOut(): Promise<void>;
    clearApiKey(): Promise<void>;
    /** T2 cloud loop; confirmations surface through the callback. */
    runCloud(input: string, confirm: (skillId: string, summary: string, signal?: AbortSignal) => Promise<boolean>, options?: {
      signal?: AbortSignal;
      history?: ModelTurnRequest["messages"];
      onEvent?: (event: AgentEvent) => void;
    }): Promise<AgentResult>;
  };
  /** Display-only version strings. */
  appVersion?: string;
  appVersionCode?: number;
  platform?: string;
  /**
   * APK update bridge (docs/shared/protocol.md §15). Absent in unit tests that do not
   * care about updates and in any build that predates the feature; the settings
   * screen then hides the update row instead of offering a dead button.
   */
  update?: ApkUpdateBridge;
  /**
   * Ed25519 verify used to authenticate the update manifest. Production binds the
   * native module's `verifyText`; a fake is injected in tests.
   */
  verifyUpdateSignature?: UpdateVerifier;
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
