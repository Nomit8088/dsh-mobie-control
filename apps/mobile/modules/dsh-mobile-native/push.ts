import { requireOptionalNativeModule } from "expo";
import type { EventEmitter } from "expo";
import type { BotPushKind, BotPushSubscription, PushKind, PushSubscription } from "@dsh-mobile/protocol";

export interface NativePushScope {
  /** SHA-256 fingerprint of the platform, login, device-key and registration identity. */
  scopeKey: string;
  deviceId: string;
  accountId: string;
  loginSessionId: string;
  registrationId: string;
  registrationEpoch: number;
  absoluteExpiresAt: number;
  platformId: string;
  platformOrigin: string;
}

export interface NativePushState {
  status: "unsupported" | "notConfigured" | "playServicesUnavailable" | "tokenPending" | "tokenUnavailable" | "ready" | "storageUnavailable";
  notificationStatus: "unsupported" | "appNotificationsDisabled" | "channelDisabled" | "enabled";
  taskPush?: true;
  milestoneStatus?: NativePushState["notificationStatus"];
  backgroundRestricted: boolean;
  scopeKey: string | null;
  /** Provider credential for a protected Gateway channel bind. */
  token: string | null;
  tokenVersion: string | null;
  generationFloor: number;
  preparedChannelGeneration: number | null;
  /** Locally installed Gateway ACK. Delivery status is separate. */
  activeChannelGeneration: number | null;
  preferences: Array<{ hostId: string; revision: number; kinds: PushKind[]; synced: boolean }>;
  botPreferences?: Array<{ nodeId: string; botId: string; revision: number; kinds: BotPushKind[]; synced: boolean }>;
}

export interface NativePushOpen {
  deliveryId: string;
  scopeKey: string;
  expiresAt: number;
  targetKind?: "host" | "bot";
}

type NativePushEvents = { onPushStateChanged: () => void; onPushOpen: () => void };

export interface NativePlatformPush extends EventEmitter<NativePushEvents> {
  getState(): Promise<NativePushState>;
  requestToken(): Promise<NativePushState>;
  /** Retire an invalid channel token, then request a replacement for the current scope. */
  refreshToken(scopeKey: string, tokenVersion: string): Promise<NativePushState>;
  /** Commit a verified current login and registration, or retire the local authority. */
  setScope(scope: NativePushScope | null): boolean;
  prepareChannel(scopeKey: string, tokenVersion: string, channelGeneration: number): boolean;
  bindChannel(scopeKey: string, tokenVersion: string, channelGeneration: number): boolean;
  retireChannel(scopeKey: string, channelGeneration: number): boolean;
  /** Changes local delivery eligibility synchronously before any Gateway request. */
  setPreferenceIntent(scopeKey: string, hostId: string, revision: number, kinds: PushKind[]): boolean;
  applyPreference(scopeKey: string, channelGeneration: number, hostId: string, revision: number, subscriptions: PushSubscription[]): boolean;
  /** Withdraw a closed event locally and fence any late delivery for it. */
  retireEvent(scopeKey: string, hostId: string, eventId: string): boolean;
  /** Bot push preference & event lifecycle (M4; optional on older APKs). */
  setBotPreferenceIntent?(scopeKey: string, nodeId: string, botId: string, revision: number, kinds: BotPushKind[]): boolean;
  applyBotPreference?(scopeKey: string, channelGeneration: number, nodeId: string, botId: string, revision: number, subscriptions: BotPushSubscription[]): boolean;
  retireBotEvent?(scopeKey: string, nodeId: string, botId: string, eventId: string): boolean;
  drainOpens(): Promise<NativePushOpen[]>;
  matchesBotOpen?(scopeKey: string, deliveryId: string, nodeId: string, botId: string, kind: BotPushKind, eventId: string): boolean;
  ackOpen(deliveryId: string): Promise<boolean>;
}

export function getNativePlatformPush(): NativePlatformPush | null {
  return requireOptionalNativeModule<NativePlatformPush>("DshMobilePush");
}
