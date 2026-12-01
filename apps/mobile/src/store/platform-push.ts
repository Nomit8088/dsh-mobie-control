import {
  PUSH_CAPABILITY,
  isBotPushDeliveryId,
  type BotPushKind,
  type BotPushResolveResponse,
  type PushKind,
  type PushResolveResponse,
  type PushStatusResponse,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { NativePlatformPush, NativePushScope, NativePushState } from "../../modules/dsh-mobile-native/push.ts";
import type { PlatformHostPreferences, PlatformReminderKind } from "./platform-host-preferences.ts";

const providerKinds: Record<PlatformReminderKind, PushKind> = {
  approval: "approval/request", question: "question/request", "turn-result": "session/turn-ended",
};

export interface PlatformPushSnapshot {
  readonly status: "checking" | "unsupported" | "available" | "syncing" | "active";
  readonly nativeStatus?: NativePushState["status"];
  readonly notifications?: NativePushState["notificationStatus"];
  readonly hosts: ReadonlyMap<string, "unsupported" | "syncing" | "active">;
}

interface Admission {
  readonly scope: NativePushScope;
  /** Only current, verified computer rows. An unknown list must not clear preferences. */
  readonly hosts: ReadonlyMap<string, PlatformHostPreferences | null | undefined> | null;
  readonly routeReady: boolean;
}

interface Options {
  readonly native: NativePlatformPush;
  readonly account: Pick<
    PlatformAccountClient,
    "getPushCapabilities" | "getHostPushStatus" | "updatePushChannel" | "updatePushPreferences" | "resolvePushDelivery"
  > & Partial<Pick<PlatformAccountClient, "getBotPushStatus" | "setBotPushPreferences" | "resolveBotPush">>;
  admission(): Admission | null;
}

const emptyHosts = new Map<string, "unsupported" | "syncing" | "active">();
const unsupported: PlatformPushSnapshot = { status: "unsupported", hosts: emptyHosts };
export const unsupportedPlatformPush = () => unsupported;
export function platformPushStatusLabel(state: PlatformPushSnapshot): string {
  if (state.notifications === "appNotificationsDisabled") return "系统通知已关闭";
  if (state.notifications === "channelDisabled") return "独立推送通道已关闭";
  if (state.nativeStatus === "playServicesUnavailable") return "Google Play 服务不可用";
  if (state.nativeStatus === "storageUnavailable") return "本机推送状态暂不可读";
  switch (state.status) {
    case "checking": return "正在核对推送通道";
    case "unsupported": return "独立推送不可用";
    case "available": return "可为电脑开启";
    case "syncing": return "推送待同步";
    case "active": return "推送通道已登记";
  }
}

const RETRY_LIMIT_MS = 60_000;
const CAPABILITY_TTL_MS = 5 * 60_000;

function sameKinds(a: readonly PushKind[], b: readonly PushKind[]): boolean {
  return a.length === b.length && a.every(kind => b.includes(kind));
}

function desiredKinds(preferences: PlatformHostPreferences | null | undefined): PushKind[] {
  return preferences?.pushEnabled && preferences.reminders?.enabled ? preferences.reminders.kinds.map(kind => providerKinds[kind]) : [];
}

/** Coordinates local intent and authenticated platform ACKs. Native can receive while JS is absent. */
export class PlatformPush {
  private readonly options: Options;
  private readonly listeners = new Set<() => void>();
  private snapshot: PlatformPushSnapshot = { status: "checking", hosts: emptyHosts };
  private foreground = false;
  private appliedScope: string | null = null;
  private work?: AbortController;
  private retry?: ReturnType<typeof setTimeout>;
  private queued = false;
  private again = false;
  private failures = 0;
  private features: { scopeKey: string; enabled: boolean; expiresAt: number } | null = null;
  private retiredChannel: { scopeKey: string; generation: number } | null = null;
  private tokenRequestedAt = 0;
  private synchronizedCursor = 0;
  private statusCursor = 0;
  private readonly hostStatus = new Map<string, { status: PushStatusResponse; expiresAt: number }>();
  private openFailure?: () => void;
  private openListener?: (target: PushResolveResponse, isCurrent: () => boolean) => void;
  private botOpenFailure?: () => void;
  private botOpenListener?: (target: BotPushResolveResponse, isCurrent: () => boolean) => void;
  private readonly opened = new Set<string>();

  constructor(options: Options) {
    this.options = options;
    options.native.addListener("onPushStateChanged", () => this.schedule());
    options.native.addListener("onPushOpen", () => this.schedule());
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly observeOpens = (listener: (target: PushResolveResponse, isCurrent: () => boolean) => void, onFailure: () => void) => {
    this.openListener = listener;
    this.openFailure = onFailure;
    this.schedule();
    return () => {
      if (this.openListener !== listener) return;
      this.openListener = undefined;
      this.openFailure = undefined;
    };
  };

  readonly observeBotOpens = (listener: (target: BotPushResolveResponse, isCurrent: () => boolean) => void, onFailure: () => void) => {
    this.botOpenListener = listener;
    this.botOpenFailure = onFailure;
    this.schedule();
    return () => {
      if (this.botOpenListener !== listener) return;
      this.botOpenListener = undefined;
      this.botOpenFailure = undefined;
    };
  };

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!foreground) {
      this.work?.abort();
      clearTimeout(this.retry);
    } else {
      this.features = null;
      this.schedule();
    }
  }

  invalidate(): boolean {
    this.work?.abort();
    clearTimeout(this.retry);
    const cleared = this.options.native.setScope(null);
    this.appliedScope = null;
    this.features = null;
    this.retiredChannel = null;
    this.hostStatus.clear();
    this.tokenRequestedAt = 0;
    this.opened.clear();
    this.publish({ status: "checking", hosts: emptyHosts });
    return cleared;
  }

  retireEvent(hostId: string, eventId: string): void {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (scopeKey && scopeKey === this.appliedScope) this.options.native.retireEvent(scopeKey, hostId, eventId);
  }

  retireBotEvent(nodeId: string, botId: string, eventId: string): void {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (scopeKey && scopeKey === this.appliedScope) {
      this.options.native.retireBotEvent?.(scopeKey, nodeId, botId, eventId);
    }
  }

  /** Enable or update Bot push preferences on the active FCM channel for one `(nodeId, botId)`. */
  async syncBotPreferences(
    nodeId: string,
    botId: string,
    kinds: readonly BotPushKind[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const admission = this.options.admission();
    if (!admission || !this.options.account.setBotPushPreferences || this.appliedScope !== admission.scope.scopeKey) {
      return false;
    }
    const { scopeKey, registrationId } = admission.scope;
    const state = await this.options.native.getState();
    if (signal?.aborted || state.scopeKey !== scopeKey || !state.activeChannelGeneration) return false;
    const previous = state.botPreferences?.find(pref => pref.nodeId === nodeId && pref.botId === botId);
    const revision = Math.max((previous?.revision ?? 0) + 1, Date.now());
    this.options.native.setBotPreferenceIntent?.(scopeKey, nodeId, botId, revision, [...kinds]);
    const result = await this.options.account.setBotPushPreferences(
      { registrationId, channelGeneration: state.activeChannelGeneration, nodeId, botId, revision, kinds: [...kinds] },
      signal,
    );
    if (!result.ok || result.value.revision !== revision) return false;
    if (this.options.admission()?.scope.scopeKey !== scopeKey) return false;
    this.options.native.applyBotPreference?.(
      scopeKey,
      state.activeChannelGeneration,
      nodeId,
      botId,
      revision,
      [...result.value.subscriptions],
    );
    return true;
  }

  schedule(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      const admission = this.options.admission();
      if (!admission) return;
      if (this.appliedScope !== admission.scope.scopeKey) {
        this.work?.abort();
        try {
          if (!this.options.native.setScope(admission.scope)) throw new Error("Unable to install the local push scope");
        } catch {
          this.publish({ ...unsupported, nativeStatus: "storageUnavailable" });
          return;
        }
        this.appliedScope = admission.scope.scopeKey;
        this.opened.clear();
      }
      if (!this.foreground) return;
      clearTimeout(this.retry);
      if (this.work) { this.again = true; return; }
      const controller = new AbortController();
      this.work = controller;
      const complete = (retry: boolean) => {
        this.work = undefined;
        if (this.again) {
          this.again = false;
          this.schedule();
        } else if (this.foreground && retry) {
          this.retry = setTimeout(() => this.schedule(), Math.min(RETRY_LIMIT_MS, 2000 * 2 ** Math.min(++this.failures, 5)));
        } else this.failures = 0;
      };
      void this.reconcile(admission, controller.signal).then(complete, () => complete(true));
    });
  }

  /** Apply explicit narrowing locally even if a network request is already in progress. */
  async applyLocalIntents(): Promise<void> {
    const admission = this.options.admission();
    if (!admission?.hosts || this.appliedScope !== admission.scope.scopeKey) { this.schedule(); return; }
    const { native } = this.options;
    const scopeKey = admission.scope.scopeKey;
    // Native reads current revisions and applies writes atomically. The setter refuses older concurrent intents.
    await native.getState().then(state => {
      const latest = this.options.admission();
      if (state.scopeKey !== scopeKey || latest?.scope.scopeKey !== scopeKey || !latest.hosts) return;
      this.applyIntents(state, latest);
      this.schedule();
    });
  }

  private applyIntents(state: NativePushState, admission: Admission): void {
    const { native } = this.options;
    const { scope, hosts } = admission;
    if (!hosts || state.scopeKey !== scope.scopeKey) return;
    const stored = new Map(state.preferences.map(preference => [preference.hostId, preference]));
    for (const hostId of new Set([...stored.keys(), ...hosts.keys()])) {
      const previous = stored.get(hostId);
      const preference = hosts.get(hostId);
      if (hosts.has(hostId) && preference === undefined) continue;
      const kinds = desiredKinds(preference ?? null);
      if (sameKinds(previous?.kinds ?? [], kinds)) continue;
      const revision = Math.max((previous?.revision ?? 0) + 1, Date.now());
      native.setPreferenceIntent(scope.scopeKey, hostId, revision, kinds);
    }
  }

  private async reconcile(admission: Admission, signal: AbortSignal): Promise<boolean> {
    const { account, native } = this.options;
    const { scopeKey, registrationId } = admission.scope;
    const authorized = () => this.options.admission()?.scope.scopeKey === scopeKey && this.appliedScope === scopeKey;
    const current = () => !signal.aborted && this.foreground && authorized();
    let state = await native.getState();
    if (!current() || state.scopeKey !== scopeKey) return false;
    const latest = this.options.admission();
    if (!latest || latest.scope.scopeKey !== scopeKey) return false;
    this.applyIntents(state, latest);
    state = await native.getState();
    if (!current()) return false;
    const retryOpen = await this.consumeOpen(admission, current, authorized, signal);
    if (!current()) return false;
    if (state.status === "unsupported" || state.status === "notConfigured" || state.status === "storageUnavailable") {
      this.publish({ ...unsupported, nativeStatus: state.status, notifications: state.notificationStatus });
      return false;
    }
    if (!this.features || this.features.scopeKey !== scopeKey || this.features.expiresAt <= Date.now()) {
      const capability = await account.getPushCapabilities(signal);
      if (!current()) return false;
      if (!capability.ok && capability.recoverable && capability.status !== 404) return true;
      const enabled = capability.ok && capability.value.capabilities[0] === PUSH_CAPABILITY && capability.value.providers.includes("fcm");
      this.features = { enabled, scopeKey, expiresAt: Date.now() + (enabled || capability.ok ? CAPABILITY_TTL_MS : 30_000) };
    }
    if (!this.features.enabled || state.status === "playServicesUnavailable") {
      this.publish({ ...unsupported, nativeStatus: state.status, notifications: state.notificationStatus });
      return !this.features.enabled;
    }
    const hosts = this.options.admission()?.hosts;
    if (!hosts) {
      this.publish({ status: "checking", hosts: emptyHosts, nativeStatus: state.status, notifications: state.notificationStatus });
      return true;
    }
    for (const hostId of this.hostStatus.keys()) if (!hosts.has(hostId)) this.hostStatus.delete(hostId);
    const desiredHosts = [...hosts].filter(([, preference]) => desiredKinds(preference).length > 0).map(([hostId]) => hostId);
    if (!desiredHosts.length) {
      if ([...hosts.values()].includes(undefined)) return true;
      const generation = state.activeChannelGeneration ?? state.preparedChannelGeneration;
      if (generation && native.retireChannel(scopeKey, generation)) this.retiredChannel = { scopeKey, generation };
      this.publish({ status: "available", hosts: emptyHosts, nativeStatus: state.status, notifications: state.notificationStatus });
      const retired = this.retiredChannel;
      if (!retired || retired.scopeKey !== scopeKey) return retryOpen;
      const result = await account.updatePushChannel({ action: "retire", registrationId, channelGeneration: retired.generation }, signal);
      if (!current()) return false;
      if (!result.ok && result.recoverable) return true;
      if (this.retiredChannel === retired) this.retiredChannel = null;
      return retryOpen;
    }
    const checked = new Map<string, "unsupported" | "syncing" | "active">();
    let statusChecks = 0;
    const offsetStatus = this.statusCursor % desiredHosts.length;
    const hostOrder = [...desiredHosts.slice(offsetStatus), ...desiredHosts.slice(0, offsetStatus)];
    for (const [index, hostId] of hostOrder.entries()) {
      let cached = this.hostStatus.get(hostId);
      if ((!cached || cached.expiresAt <= Date.now()) && statusChecks < 4) {
        statusChecks++;
        this.statusCursor = offsetStatus + index + 1;
        const result = await account.getHostPushStatus(registrationId, hostId, signal);
        if (!current()) return false;
        if (result.ok) {
          cached = { status: result.value, expiresAt: Date.now() + (result.value.hostAvailable ? 45_000 : 30_000) };
          this.hostStatus.set(hostId, cached);
        } else if (result.status === 403 || result.status === 404) {
          cached = { status: { schemaVersion: 1, hostAvailable: false, channelGeneration: null, channelActive: false, channelState: "missing" }, expiresAt: Date.now() + 30_000 };
          this.hostStatus.set(hostId, cached);
        } else cached = undefined;
      }
      if (cached && cached.expiresAt > Date.now()) {
        if (!cached.status.hostAvailable) checked.set(hostId, "unsupported");
        const remote = cached.status;
        const generation = state.activeChannelGeneration ?? state.preparedChannelGeneration;
        if (remote.channelState === "invalid-token" && generation === remote.channelGeneration && state.tokenVersion) {
          await native.refreshToken(scopeKey, state.tokenVersion);
          this.hostStatus.clear();
          return true;
        }
        if (state.activeChannelGeneration && remote.channelGeneration !== null && remote.channelGeneration >= state.activeChannelGeneration
          && (remote.channelGeneration !== state.activeChannelGeneration || !remote.channelActive)) {
          native.retireChannel(scopeKey, state.activeChannelGeneration);
          this.hostStatus.clear();
          return true;
        }
      }
    }
    if (checked.size === desiredHosts.length) {
      this.publish({ status: "available", hosts: checked, nativeStatus: state.status, notifications: state.notificationStatus });
      return true;
    }
    if (state.status !== "ready" || !state.token || !state.tokenVersion) {
      if (Date.now() - this.tokenRequestedAt >= 15_000) {
        this.tokenRequestedAt = Date.now();
        state = await native.requestToken();
        if (!current()) return false;
      }
      if (state.status !== "ready" || !state.token || !state.tokenVersion) {
        this.publish({ status: "syncing", hosts: checked, nativeStatus: state.status, notifications: state.notificationStatus });
        return true;
      }
    }
    const tokenVersion = state.tokenVersion;
    let channelGeneration = state.activeChannelGeneration;
    if (!channelGeneration) {
      channelGeneration = state.preparedChannelGeneration ?? Math.max(Date.now(), state.generationFloor + 1);
      if (!native.prepareChannel(scopeKey, tokenVersion, channelGeneration)) return true;
      const result = await account.updatePushChannel({ action: "bind", registrationId, channelGeneration, provider: "fcm", token: state.token }, signal);
      if (!current()) return false;
      if (!result.ok || !result.value.active || result.value.channelGeneration !== channelGeneration) {
        this.hostStatus.clear();
        if (!result.ok && result.status === 409) {
          // Re-query before rotating, so an interrupted request can still recover its accepted generation.
          const remote = await account.getHostPushStatus(registrationId, desiredHosts[0]!, signal);
          if (!current()) return false;
          if (remote.ok && remote.value.channelState === "invalid-token") await native.refreshToken(scopeKey, tokenVersion);
          if (current()) native.retireChannel(scopeKey, channelGeneration);
        } else if (!result.ok && !result.recoverable) native.retireChannel(scopeKey, channelGeneration);
        this.publish({ status: "syncing", hosts: checked, nativeStatus: state.status, notifications: state.notificationStatus });
        return true;
      }
      if (!native.bindChannel(scopeKey, tokenVersion, channelGeneration)) return true;
      this.hostStatus.clear();
      state = await native.getState();
      if (!current()) return false;
    }
    const candidates = state.preferences.filter(preference => !preference.synced && (preference.kinds.length === 0 || !checked.has(preference.hostId)));
    const offset = this.synchronizedCursor % Math.max(1, candidates.length);
    const batch = [...candidates.slice(offset), ...candidates.slice(0, offset)].slice(0, 4);
    this.synchronizedCursor = offset + batch.length;
    for (const preference of batch) {
      if (!current()) return false;
      if (!sameKinds(preference.kinds, desiredKinds(this.options.admission()?.hosts?.get(preference.hostId) ?? null))) continue;
      const result = await account.updatePushPreferences({ registrationId, hostId: preference.hostId, channelGeneration,
        revision: preference.revision, kinds: [...preference.kinds] }, signal);
      if (!current()) return false;
      if (result.ok && result.value.revision === preference.revision
        && sameKinds(preference.kinds, desiredKinds(this.options.admission()?.hosts?.get(preference.hostId) ?? null))
        && sameKinds(preference.kinds, result.value.subscriptions.map(item => item.kind))) {
        native.applyPreference(scopeKey, channelGeneration, preference.hostId, preference.revision, result.value.subscriptions);
      }
    }
    state = await native.getState();
    if (!current() || state.scopeKey !== scopeKey) return false;
    const pending = new Map(checked);
    const latestHosts = this.options.admission()?.hosts;
    for (const [hostId, preferences] of latestHosts ?? []) {
      const kinds = desiredKinds(preferences);
      if (!kinds.length || checked.has(hostId)) continue;
      const synced = state.activeChannelGeneration === channelGeneration && state.preferences.some(preference =>
        preference.hostId === hostId && preference.synced && sameKinds(preference.kinds, kinds));
      pending.set(hostId, synced ? "active" : "syncing");
    }
    const retry = [...pending.values()].includes("syncing") || state.preferences.some(preference => !preference.synced);
    this.publish({ status: retry ? "syncing" : "active", hosts: pending,
      nativeStatus: state.status, notifications: state.notificationStatus });
    return retry || retryOpen || pending.size > 0;
  }

  private async consumeOpen(admission: Admission, current: () => boolean, authorized: () => boolean, signal: AbortSignal): Promise<boolean> {
    const hostOpen = this.openListener;
    const botOpen = this.botOpenListener;
    if (!hostOpen && !botOpen) return false;
    const { native, account } = this.options;
    const opens = await native.drainOpens();
    if (!current()) return false;
    let target: (typeof opens)[number] | undefined;
    for (let i = opens.length - 1; i >= 0; i--) {
      const candidate = opens[i]!;
      if (candidate.scopeKey !== admission.scope.scopeKey || this.opened.has(candidate.deliveryId)) continue;
      if (candidate.expiresAt <= Date.now()) {
        await native.ackOpen(candidate.deliveryId);
        if (!current()) return false;
        continue;
      }
      const candidateIsBot = candidate.targetKind === "bot" || isBotPushDeliveryId(candidate.deliveryId);
      if (candidateIsBot) {
        if (!botOpen || !account.resolveBotPush) continue;
        target = candidate;
        break;
      }
      if (!hostOpen || !admission.routeReady) continue;
      target = candidate;
      break;
    }
    if (!target) return false;

    const isBot = target.targetKind === "bot" || isBotPushDeliveryId(target.deliveryId);
    if (isBot) {
      // Bot pushes navigate to BotChatScreen over public WSS and NEVER wait for Tailscale (`routeReady`).
      if (!botOpen || !account.resolveBotPush) return false;
      const resolved = await account.resolveBotPush(admission.scope.registrationId, target.deliveryId, signal);
      if (!current() || this.botOpenListener !== botOpen) return false;
      if (!resolved.ok && resolved.recoverable && resolved.status !== 404) return true;
      if (!await native.ackOpen(target.deliveryId) || !current()) return false;
      if (this.opened.size >= 64) this.opened.delete(this.opened.values().next().value!);
      this.opened.add(target.deliveryId);
      if (resolved.ok) {
        botOpen(resolved.value, () => authorized() && this.foreground && this.botOpenListener === botOpen && Date.now() < target.expiresAt);
      } else {
        this.botOpenFailure?.();
      }
      return false;
    }

    if (!hostOpen || !admission.routeReady) return false;
    const resolved = await account.resolvePushDelivery(admission.scope.registrationId, target.deliveryId, signal);
    if (!current() || this.openListener !== hostOpen) return false;
    if (!resolved.ok && resolved.recoverable && resolved.status !== 404) return true;
    if (!await native.ackOpen(target.deliveryId) || !current()) return false;
    if (this.opened.size >= 64) this.opened.delete(this.opened.values().next().value!);
    this.opened.add(target.deliveryId);
    if (resolved.ok) hostOpen(resolved.value, () => authorized() && this.foreground && this.openListener === hostOpen && Date.now() < target.expiresAt);
    else this.openFailure?.();
    return false;
  }

  private publish(snapshot: PlatformPushSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
