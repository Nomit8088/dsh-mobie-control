import type { PlatformPush } from "./platform-push.ts";
import type { BotCache } from "./bot-cache.ts";
import type { BotStore } from "./bot-store.ts";
import type { BotAccountLibraryStore } from "./bot-account-library.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
/**
 * Runtime dependency container injected into the UI/store by the app bootstrap
 * (`apps/mobile/src/bootstrap.ts`).
 *
 * The App is a gateway-managed client only: it logs in against the public
 * platform, enrolls this phone's node and connects to platform-authorized DSH
 * instances over the business channel. There is no host-local pairing world,
 * so this container carries only the platform surface plus phone-local tools
 * (device control, on-device assistant, updates and diagnostics).
 */
import type { DeviceControlApi } from "../contracts/device-control.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { DiagnosticsRuntime } from "../contracts/diagnostics.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { ApkUpdateBridge, UpdateVerifier } from "../contracts/update.ts";
import type { ModelConfig, ModelSettings } from "../agent/models.ts";
import type { AgentEvent, AgentResult, ModelTurnRequest } from "../agent/loop.ts";
import type { AssistantConversation } from "../agent/conversation.ts";
import type { LocalResumeContext } from "../agent/task-owner.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformBusinessStore } from "./platform-business.ts";
import type { PendingNotificationDeduplicator } from "./pending-correlation.ts";
import type { PlatformRecentSessions } from "./platform-recent.ts";
import type { PlatformOfflineOutbox } from "./platform-outbox.ts";
import type { PlatformComputers } from "./platform-computers.ts";
import type { WorkbenchAvailability } from "./workbench-availability.ts";
import type { PlatformBackground } from "./platform-background.ts";
import type { NotificationSettings } from "../native/notification-settings.ts";
import type { NotificationPrefsStore } from "./notification-prefs.ts";
import type { NotificationCenter } from "./notification-center.ts";
import type { NotificationDestination } from "./notification-navigation.ts";
import type { AppEventStream } from "../transport/app-event-stream.ts";

export interface OfflineAssistantTurn {
  entryId: string;
  input: string;
  summary: string;
  history: ModelTurnRequest["messages"];
}

export interface AppDependencies {
  /** Phone-local key material for business leases and platform HTTP proofs. */
  crypto: DeviceCrypto;
  settingsStore: KeyValueStore;
  /** User-initiated clipboard writes from settings (diagnostics copy). */
  pluginClipboard?: PluginClipboard;
  /** Public platform account: login, phone registration and business bootstrap. */
  platformAccount?: PlatformAccountClient;
  /** Gateway-issued node enrollment state machine (Tailscale node lifecycle). */
  platformOverlay?: PlatformOverlay;
  /** Business sessions/approval/files backed by a platform-authorized instance. */
  platformBusiness?: PlatformBusinessStore;
  platformRecent?: PlatformRecentSessions;
  platformOutbox?: PlatformOfflineOutbox;
  platformComputers?: PlatformComputers;
  workbenchAvailability?: WorkbenchAvailability;
  platformBackground?: PlatformBackground;
  platformPush?: PlatformPush;
  /** Shared zero-content notification deduplicator across workbench and Bot task channels. */
  pendingNotificationDedup?: PendingNotificationDeduplicator;
  /** Account-isolated notification privacy, DND, mute, and local unread ledger (CET-19). */
  notificationPrefs?: NotificationPrefsStore;
  /** Unified foreground banner, dedup, suppression, and unread coordinator (CET-19). */
  notificationCenter?: NotificationCenter;
  /** Unified Gateway lightweight event stream (`app-events/v1`, CET-20). */
  appEventStream?: AppEventStream;
  /** Keystore-encrypted isolated offline text cache for remote Bots (`/bot/v1`). */
  botCache?: BotCache;
  /** Independent remote Bot directory & `/bot/v1` conversation store. */
  botStore?: BotStore;
  /** Per-node L1 account memory and Skills, reached over a borrowed personal Bot `/bot/v1` connection. */
  botAccountLibrary?: BotAccountLibraryStore;
  observePlatformNotificationTaps?: (
    open: (target: PlatformNotificationDestination) => void,
    onEventTap?: (destination: NotificationDestination, expiresAt: number, current: () => boolean, eventId: string, hint: boolean) => void,
  ) => () => void;
  notificationSettings?: NotificationSettings;
  /**
   * Phone-owned v2 administration (settings, permissions, tasks, audit). The UI
   * never constructs a second policy engine; native stores the authority.
   */
  deviceControl?: DeviceControlApi;
  /** Phone-local metadata preview/export; never a model or host tool. */
  diagnostics?: DiagnosticsRuntime;
  /**
   * On-device assistant (T0 offline skills + T2 cloud loop over the same skill
   * table). Absent in unit tests.
   */
  localAssistant?: {
    /** T0 offline routing (no model, no host). */
    matchOffline(input: string): { skillId: string; title: string; summary: string; risk: string; policyManaged?: boolean; args: Record<string, unknown> } | null;
    /** Execute one T0 skill directly (confirmation handled by the UI). */
    runSkill(skillId: string, args: Record<string, unknown>, signal?: AbortSignal, turn?: OfflineAssistantTurn): Promise<unknown>;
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
    subscribeResume?(listener: (context: LocalResumeContext) => void): () => void;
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
   * care about updates; the settings screen then hides the update row instead of
   * offering a dead button.
   */
  update?: ApkUpdateBridge;
  /**
   * Ed25519 verify used to authenticate the update manifest. Production binds the
   * native module's `verifyText`; a fake is injected in tests.
   */
  verifyUpdateSignature?: UpdateVerifier;
}

export type { DeviceCrypto, KeyValueStore };
