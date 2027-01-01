import {
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_TASK_PUSH,
  BOT_GROUP_PUSH_KINDS,
  BOT_PUSH_KINDS,
  isBotGroupPushDeliveryId,
  isBotPushBotResolveResponse,
  isBotPushGroupResolveResponse,
  isBotTaskPushKind,
  type BotContextV1,
  type BotGroupPushKind,
  type BotPushBotResolveResponse,
  type BotPushGroupResolveResponse,
  type BotTaskPushKind,
  type BotCoordEvent,
  makeBotPushEventId,
  PUSH_CAPABILITY,
  isBotPushDeliveryId,
  type BotPushKind,
  type PushKind,
  type PushResolveResponse,
  type PushStatusResponse,
} from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type {
  NativePlatformPush,
  NativePushForegroundEvent,
  NativePushScope,
  NativePushState,
} from "../../modules/dsh-mobile-native/push.ts";
import type { PlatformHostPreferences, PlatformReminderKind } from "./platform-host-preferences.ts";
import type { NotificationPrefsState } from "./notification-prefs.ts";

const providerKinds: Record<PlatformReminderKind, PushKind> = {
  approval: "approval/request", question: "question/request", "turn-result": "session/turn-ended",
};

export interface PlatformPushSnapshot {
  readonly status: "checking" | "unsupported" | "available" | "syncing" | "active";
  readonly nativeStatus?: NativePushState["status"];
  readonly notifications?: NativePushState["notificationStatus"];
  readonly milestoneStatus?: NativePushState["notificationStatus"];
  readonly botPreferences?: NativePushState["botPreferences"];
  readonly groupPreferences?: NativePushState["groupPreferences"];
  readonly taskPush?: boolean;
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
  > & Partial<Pick<
    PlatformAccountClient,
    "getBotPushStatus" | "setBotPushPreferences" | "resolveBotPush" | "getBotGroupPushStatus" | "setBotGroupPushPreferences"
  >>;
  admission(): Admission | null;
  botContext?(): BotContextV1 | null;
}

export function supportsTaskPush(context: BotContextV1 | null | undefined): context is BotContextV1 & { taskPush: true } {
  return context?.taskPush === true && context.negotiatedCaps.includes(BOT_CAP_TASK_PUSH)
    && context.dshDispatch === true && context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH);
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

function sameKinds<T extends string>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every(kind => b.includes(kind));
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
  private botStatusCursor = 0;
  private groupStatusCursor = 0;
  private lastDisplayDigest = "";
  private readonly hostStatus = new Map<string, { status: PushStatusResponse; expiresAt: number }>();
  private openFailure?: () => void;
  private openListener?: (target: PushResolveResponse, isCurrent: () => boolean) => void;
  private botOpenFailure?: () => void;
  private canOpenBot?: () => boolean;
  private botOpenListener?: (target: BotPushBotResolveResponse, isCurrent: () => boolean) => void;
  private groupOpenFailure?: () => void;
  private canOpenGroup?: () => boolean;
  private groupOpenListener?: (target: BotPushGroupResolveResponse, isCurrent: () => boolean) => void;
  private foregroundEventListener?: (event: NativePushForegroundEvent) => void;
  private readonly opened = new Set<string>();
  private readonly readEvents = new Set<string>();

  constructor(options: Options) {
    this.options = options;
    options.native.addListener("onPushStateChanged", () => this.schedule());
    options.native.addListener("onPushOpen", () => this.schedule());
    options.native.addListener("onPushForegroundEvent", (event) => {
      if (event) this.foregroundEventListener?.(event);
    });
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

  readonly observeBotOpens = (listener: (target: BotPushBotResolveResponse, isCurrent: () => boolean) => void, onFailure: () => void, canOpen?: () => boolean) => {
    this.botOpenListener = listener;
    this.canOpenBot = canOpen;
    this.botOpenFailure = onFailure;
    this.schedule();
    return () => {
      if (this.botOpenListener !== listener) return;
      this.botOpenListener = undefined;
      this.canOpenBot = undefined;
      this.botOpenFailure = undefined;
    };
  };

  readonly observeGroupOpens = (
    listener: (target: BotPushGroupResolveResponse, isCurrent: () => boolean) => void,
    onFailure: () => void,
    canOpen?: () => boolean,
  ) => {
    this.groupOpenListener = listener;
    this.canOpenGroup = canOpen;
    this.groupOpenFailure = onFailure;
    this.schedule();
    return () => {
      if (this.groupOpenListener !== listener) return;
      this.groupOpenListener = undefined;
      this.canOpenGroup = undefined;
      this.groupOpenFailure = undefined;
    };
  };

  readonly observeForegroundEvents = (listener: (event: NativePushForegroundEvent) => void) => {
    this.foregroundEventListener = listener;
    return () => {
      if (this.foregroundEventListener === listener) this.foregroundEventListener = undefined;
    };
  };

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    try { this.options.native.setAppForeground?.(foreground); } catch { /* legacy APK */ }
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
    this.lastDisplayDigest = "";
    this.hostStatus.clear();
    this.tokenRequestedAt = 0;
    this.opened.clear();
    this.readEvents.clear();
    this.publish({ status: "checking", hosts: emptyHosts });
    return cleared;
  }

  syncDisplayPreferences(privacyMode: "hidden" | "source", targetLabels: Record<string, string>, prefs?: NotificationPrefsState): boolean {
    const scope = this.options.admission()?.scope;
    const native = this.options.native;
    if (!scope || scope.scopeKey !== this.appliedScope) return false;
    if (prefs && (!prefs.loaded || prefs.scope?.accountId !== scope.accountId || prefs.scope.platformOrigin !== scope.platformOrigin)) return false;
    const { scopeKey } = scope;
    // Native host subscriptions use the bare ID. Group and Bot subscriptions already include their prefix.
    const nativeId = (key: string) => key.replace(/^host:/u, "");
    const labels = Object.fromEntries(Object.entries(targetLabels).map(([key, value]) => [nativeId(key), value]));
    const rules = prefs && JSON.stringify({ ...prefs.dnd, muted: Object.fromEntries(Object.entries(prefs.mutedTargets)
      .filter(([, rule]) => rule.muted).map(([key, rule]) => [nativeId(key), rule.allowMention === true])) });
    const digest = JSON.stringify([scopeKey, privacyMode, rules, Object.entries(labels).sort(([a], [b]) => a.localeCompare(b))]);
    if (digest === this.lastDisplayDigest) return true;
    const ok = rules && native.setDeliveryPreferences
      ? native.setDeliveryPreferences(scopeKey, privacyMode, labels, rules)
      : native.setDisplayPreferences?.(scopeKey, privacyMode, labels) ?? false;
    if (ok) this.lastDisplayDigest = digest;
    return ok;
  }

  claimOnlineEvent(targetKey: string, eventId: string): boolean {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (!scopeKey || scopeKey !== this.appliedScope || !this.options.native.claimOnlineEvent) return true;
    return this.options.native.claimOnlineEvent(scopeKey, targetKey, eventId);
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

  /** Fence all local subscriptions and outstanding taps for a definitively revoked target. */
  async revokeBot(nodeId: string, botId: string): Promise<void> {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (!scopeKey || scopeKey !== this.appliedScope) return;
    const state = await this.options.native.getState();
    if (state.scopeKey !== scopeKey || this.appliedScope !== scopeKey || this.options.admission()?.scope.scopeKey !== scopeKey) return;
    const old = state.botPreferences?.find(p => p.nodeId === nodeId && p.botId === botId);
    if (old?.kinds.length && this.options.native.setBotPreferenceIntent?.(scopeKey, nodeId, botId, Math.max(old.revision + 1, Date.now()), [])) {
      this.schedule();
    }
  }

  retireReadEvents(context: BotContextV1, threadId: string, events: readonly BotCoordEvent[]): void {
    const { nodeId, botId } = context;
    const scope = this.options.admission()?.scope;
    if (!scope || this.taskContext(nodeId, botId, scope) !== context) return;
    const kinds = this.snapshot.botPreferences?.find(p => p.nodeId === nodeId && p.botId === botId && p.synced)?.kinds;
    if (!kinds) return;
    for (const event of events) {
      const kind = event.kind === "milestone" ? "bot/task-milestone" : event.kind === "final" ? "bot/task-result"
        : event.kind === "failure" || event.kind === "pending" ? "bot/task-attention" : null;
      if (!kind || !kinds.includes(kind) || event.occurredAt < Date.now() - 605_000) continue;
      const id = makeBotPushEventId(nodeId, botId, kind, threadId, event.eventId, data => bytesToHex(sha256(data)));
      if (this.readEvents.has(id)) continue;
      if (this.readEvents.size >= 2048) this.readEvents.delete(this.readEvents.values().next().value!);
      this.readEvents.add(id);
      this.retireBotEvent(nodeId, botId, id);
    }
  }

  private botContext(nodeId: string, botId: string, scope: NativePushScope) {
    const context = this.options.botContext?.();
    return this.foreground && context && context.nodeId === nodeId && context.botId === botId
      && context.registrationId === scope.registrationId && context.accountId === scope.accountId && context.deviceId === scope.deviceId
      && Math.min(scope.absoluteExpiresAt, context.leaseExpiresAt, context.policyExpiresAt) > Date.now() ? context : null;
  }

  private taskContext(nodeId: string, botId: string, scope: NativePushScope) {
    const context = this.botContext(nodeId, botId, scope);
    return supportsTaskPush(context) ? context : null;
  }

  canReadBotOpen(target: BotPushBotResolveResponse, context: BotContextV1): boolean {
    const scope = this.options.admission()?.scope;
    return !!scope && this.appliedScope === scope.scopeKey && target.expiresAt > Date.now()
      && this.botContext(target.nodeId, target.botId, scope) === context
      && (!isBotTaskPushKind(target.kind) || supportsTaskPush(context));
  }

  retireGroupEvent(nodeId: string, groupId: string, shared: boolean, eventId: string): void {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (scopeKey && scopeKey === this.appliedScope) {
      this.options.native.retireGroupEvent?.(scopeKey, nodeId, groupId, shared, eventId);
    }
  }

  async revokeGroup(nodeId: string, groupId: string, shared: boolean): Promise<void> {
    const scopeKey = this.options.admission()?.scope.scopeKey;
    if (!scopeKey || scopeKey !== this.appliedScope) return;
    const state = await this.options.native.getState();
    if (state.scopeKey !== scopeKey || this.appliedScope !== scopeKey || this.options.admission()?.scope.scopeKey !== scopeKey) return;
    const old = state.groupPreferences?.find(p => p.nodeId === nodeId && p.groupId === groupId && p.shared === shared);
    if (old?.kinds.length && this.options.native.setGroupPreferenceIntent?.(scopeKey, nodeId, groupId, shared, Math.max(old.revision + 1, Date.now()), [])) {
      this.schedule();
    }
  }

  async syncGroupPreferences(
    nodeId: string,
    groupId: string,
    shared: boolean,
    kinds: readonly BotGroupPushKind[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const admission = this.options.admission();
    if (
      !admission
      || !this.options.account.setBotGroupPushPreferences
      || !this.options.native.setGroupPreferenceIntent
      || !this.options.native.applyGroupPreference
      || this.appliedScope !== admission.scope.scopeKey
      || kinds.some(kind => !(BOT_GROUP_PUSH_KINDS as readonly string[]).includes(kind))
      || (shared && kinds.includes("bot/group-confirm-request"))
      || new Set(kinds).size !== kinds.length
    ) {
      return false;
    }
    const { scopeKey } = admission.scope;
    const state = await this.options.native.getState();
    if (signal?.aborted || state.scopeKey !== scopeKey || this.appliedScope !== scopeKey
      || this.options.admission()?.scope.scopeKey !== scopeKey) {
      return false;
    }
    const previous = state.groupPreferences?.find(p => p.nodeId === nodeId && p.groupId === groupId && p.shared === shared);
    const revision = Math.max((previous?.revision ?? 0) + 1, Date.now());
    if (!this.options.native.setGroupPreferenceIntent(scopeKey, nodeId, groupId, shared, revision, [...kinds])) {
      return false;
    }
    if (!state.activeChannelGeneration) {
      this.publish(
        { ...this.snapshot, status: "syncing" },
        {
          ...state,
          groupPreferences: [
            ...(state.groupPreferences ?? []).filter(p => p.nodeId !== nodeId || p.groupId !== groupId || p.shared !== shared),
            { nodeId, groupId, shared, revision, kinds: [...kinds], synced: false },
          ],
        },
      );
      this.schedule();
      return true;
    }
    return this.applyGroup(admission.scope, state.activeChannelGeneration, { nodeId, groupId, shared, revision, kinds: [...kinds] }, signal);
  }

  private async applyGroup(
    scope: NativePushScope,
    channelGeneration: number,
    preference: { nodeId: string; groupId: string; shared: boolean; revision: number; kinds: readonly BotGroupPushKind[] },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const { account, native } = this.options;
    const { nodeId, groupId, shared, revision, kinds } = preference;
    const { registrationId, scopeKey } = scope;
    const current = () => !signal?.aborted && this.appliedScope === scopeKey && this.options.admission()?.scope.scopeKey === scopeKey;
    if (!current() || !account.setBotGroupPushPreferences || !native.applyGroupPreference) return false;
    const result = await account.setBotGroupPushPreferences(
      { registrationId, channelGeneration, nodeId, groupId, shared, revision, kinds: [...kinds] },
      signal,
    );
    if (!current() || !result.ok || result.value.revision !== revision
      || !sameKinds(kinds, result.value.subscriptions.map(s => s.kind))
      || new Set(result.value.subscriptions.map(s => s.subscriptionId)).size !== kinds.length) return false;
    return native.applyGroupPreference(scopeKey, channelGeneration, nodeId, groupId, shared, revision, [...result.value.subscriptions]);
  }

  /** A full replacement must preserve the three pre-existing Bot preferences. */
  async setTaskPushKinds(context: BotContextV1, kinds: readonly BotTaskPushKind[]): Promise<boolean> {
    const { native, account } = this.options;
    const { nodeId, botId } = context;
    const scope = this.options.admission()?.scope;
    if (!scope || !native.setBotPreferenceIntent || !native.applyBotPreference || !native.matchesBotOpen || !account.getBotPushStatus
      || !account.setBotPushPreferences || kinds.some(kind => !isBotTaskPushKind(kind)) || new Set(kinds).size !== kinds.length) return false;
    const current = () => scope.scopeKey === this.appliedScope && this.options.admission()?.scope.scopeKey === scope.scopeKey
      && this.taskContext(nodeId, botId, scope) === context;
    if (!current()) return false;
    const state = await native.getState();
    if (!current() || !state.taskPush || state.scopeKey !== scope.scopeKey) return false;
    const previous = state.botPreferences?.find(p => p.nodeId === nodeId && p.botId === botId);
    const next = [...(previous?.kinds.filter(k => !isBotTaskPushKind(k)) ?? []), ...kinds];
    const revision = Math.max((previous?.revision ?? 0) + 1, Date.now());
    const additions = kinds.filter(kind => !previous?.kinds.includes(kind));
    if (additions.length) {
      if (additions.some(kind => (kind === "bot/task-milestone" ? state.milestoneStatus : state.notificationStatus) !== "enabled")) return false;
      const status = await account.getBotPushStatus(scope.registrationId, nodeId, botId, undefined, true);
      if (!current() || !status.ok || !status.value.nodeAvailable || !status.value.taskPush) return false;
    }
    if (!native.setBotPreferenceIntent(scope.scopeKey, nodeId, botId, revision, next)) return false;
    // Reflect the committed local intent immediately, even when the Gateway ACK is slow.
    this.publish({ ...this.snapshot, status: "syncing" }, { ...state, botPreferences: [
      ...(state.botPreferences ?? []).filter(p => p.nodeId !== nodeId || p.botId !== botId),
      { nodeId, botId, revision, kinds: next, synced: false },
    ] });
    this.schedule();
    return true;
  }

  /** Legacy kinds preserve existing task kinds and persist intent before channel bind when needed. */
  async syncBotPreferences(
    nodeId: string,
    botId: string,
    kinds: readonly BotPushKind[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const admission = this.options.admission();
    if (
      !admission
      || !this.options.account.setBotPushPreferences
      || !this.options.native.setBotPreferenceIntent
      || !this.options.native.applyBotPreference
      || this.appliedScope !== admission.scope.scopeKey
      || kinds.some(kind => !(BOT_PUSH_KINDS as readonly string[]).includes(kind) || isBotTaskPushKind(kind))
      || new Set(kinds).size !== kinds.length
    ) {
      return false;
    }
    const { scopeKey } = admission.scope;
    const state = await this.options.native.getState();
    if (
      signal?.aborted
      || state.scopeKey !== scopeKey
      || this.appliedScope !== scopeKey
      || this.options.admission()?.scope.scopeKey !== scopeKey
    ) {
      return false;
    }
    const previous = state.botPreferences?.find(pref => pref.nodeId === nodeId && pref.botId === botId);
    const preservedTaskKinds = Array.from(new Set(previous?.kinds.filter(isBotTaskPushKind) ?? []));
    const mergedKinds: BotPushKind[] = [...kinds, ...preservedTaskKinds];
    const revision = Math.max((previous?.revision ?? 0) + 1, Date.now());
    if (!this.options.native.setBotPreferenceIntent(scopeKey, nodeId, botId, revision, mergedKinds)) {
      return false;
    }
    if (!state.activeChannelGeneration || (preservedTaskKinds.length > 0 && !this.taskContext(nodeId, botId, admission.scope))) {
      this.publish(
        { ...this.snapshot, status: "syncing" },
        {
          ...state,
          botPreferences: [
            ...(state.botPreferences ?? []).filter(pref => pref.nodeId !== nodeId || pref.botId !== botId),
            { nodeId, botId, revision, kinds: mergedKinds, synced: false },
          ],
        },
      );
      this.schedule();
      return true;
    }
    return this.applyBot(admission.scope, state.activeChannelGeneration, { nodeId, botId, revision, kinds: mergedKinds }, signal);
  }

  private async applyBot(scope: NativePushScope, channelGeneration: number,
    preference: { nodeId: string; botId: string; revision: number; kinds: readonly BotPushKind[] }, signal?: AbortSignal): Promise<boolean> {
    const { account, native } = this.options;
    const { nodeId, botId, revision, kinds } = preference;
    const { registrationId, scopeKey } = scope;
    const tasks = kinds.some(isBotTaskPushKind);
    const ctx = tasks ? this.taskContext(nodeId, botId, scope) : null;
    const current = () => !signal?.aborted && this.appliedScope === scopeKey && this.options.admission()?.scope.scopeKey === scopeKey
      && (!tasks || !!ctx && this.taskContext(nodeId, botId, scope) === ctx);
    if (!current() || !account.setBotPushPreferences || !native.applyBotPreference) return false;
    if (tasks) {
      const status = await account.getBotPushStatus?.(registrationId, nodeId, botId, signal, true);
      if (!current() || !status?.ok || !status.value.taskPush || !status.value.nodeAvailable || !status.value.channelActive
        || status.value.channelGeneration !== channelGeneration) return false;
    }
    const result = await account.setBotPushPreferences({ registrationId, channelGeneration, nodeId, botId, revision, kinds: [...kinds] }, signal);
    if (!current() || !result.ok || result.value.revision !== revision
      || !sameKinds(kinds, result.value.subscriptions.map(s => s.kind))
      || new Set(result.value.subscriptions.map(s => s.subscriptionId)).size !== kinds.length) return false;
    return native.applyBotPreference(scopeKey, channelGeneration, nodeId, botId, revision, [...result.value.subscriptions]);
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
        this.readEvents.clear();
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
    const botDemand = state.botPreferences?.filter(p => p.kinds.length > 0) ?? [];
    const groupDemand = state.groupPreferences?.filter(p => p.kinds.length > 0) ?? [];
    const directory = this.options.admission()?.hosts;
    const hosts = directory ?? new Map<string, PlatformHostPreferences>();
    for (const hostId of this.hostStatus.keys()) if (!hosts.has(hostId)) this.hostStatus.delete(hostId);
    const desiredHosts = [...hosts].filter(([, preference]) => desiredKinds(preference).length > 0).map(([hostId]) => hostId);
    if (!desiredHosts.length && !botDemand.length && !groupDemand.length) {
      if (!directory || [...hosts.values()].includes(undefined)) {
        if (state.activeChannelGeneration) {
          for (const preference of state.botPreferences ?? []) {
            if (!preference.synced) await this.applyBot(admission.scope, state.activeChannelGeneration, preference, signal);
            if (!current()) return false;
          }
          for (const preference of state.groupPreferences ?? []) {
            if (!preference.synced) await this.applyGroup(admission.scope, state.activeChannelGeneration, preference, signal);
            if (!current()) return false;
          }
        }
        this.publish({ status: "checking", hosts: emptyHosts }, state);
        return true;
      }
      const generation = state.activeChannelGeneration ?? state.preparedChannelGeneration;
      if (generation && native.retireChannel(scopeKey, generation)) this.retiredChannel = { scopeKey, generation };
      this.publish({ status: "available", hosts: emptyHosts }, state);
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
    const offsetStatus = this.statusCursor % Math.max(1, desiredHosts.length);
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
    if (!botDemand.length && !groupDemand.length && checked.size === desiredHosts.length) {
      this.publish({ status: "available", hosts: checked }, state);
      return true;
    }
    const firstBot = botDemand[this.botStatusCursor++ % Math.max(1, botDemand.length)];
    if (firstBot && state.activeChannelGeneration && account.getBotPushStatus) {
      const status = await account.getBotPushStatus(registrationId, firstBot.nodeId, firstBot.botId, signal);
      if (!current()) return false;
      if (!status.ok && status.status === 403) {
        await this.revokeBot(firstBot.nodeId, firstBot.botId);
        return true;
      }
      if (status.ok && (status.value.channelGeneration === null || status.value.channelGeneration > state.activeChannelGeneration
        || (status.value.channelGeneration === state.activeChannelGeneration && !status.value.channelActive))) {
        if (status.value.channelState === "invalid-token" && status.value.channelGeneration === state.activeChannelGeneration && state.tokenVersion) await native.refreshToken(scopeKey, state.tokenVersion);
        else native.retireChannel(scopeKey, state.activeChannelGeneration);
        return true;
      }
    }
    const firstGroup = groupDemand[this.groupStatusCursor++ % Math.max(1, groupDemand.length)];
    if (firstGroup && state.activeChannelGeneration && account.getBotGroupPushStatus) {
      const status = await account.getBotGroupPushStatus(registrationId, firstGroup.nodeId, firstGroup.groupId, firstGroup.shared, signal);
      if (!current()) return false;
      if (!status.ok && (status.status === 403 || status.status === 404)) {
        await this.revokeGroup(firstGroup.nodeId, firstGroup.groupId, firstGroup.shared);
        return true;
      }
      if (status.ok && (status.value.channelGeneration === null || status.value.channelGeneration > state.activeChannelGeneration
        || (status.value.channelGeneration === state.activeChannelGeneration && !status.value.channelActive))) {
        if (status.value.channelState === "invalid-token" && status.value.channelGeneration === state.activeChannelGeneration && state.tokenVersion) await native.refreshToken(scopeKey, state.tokenVersion);
        else native.retireChannel(scopeKey, state.activeChannelGeneration);
        return true;
      }
    }
    if (state.status !== "ready" || !state.token || !state.tokenVersion) {
      if (Date.now() - this.tokenRequestedAt >= 15_000) {
        this.tokenRequestedAt = Date.now();
        state = await native.requestToken();
        if (!current()) return false;
      }
      if (state.status !== "ready" || !state.token || !state.tokenVersion) {
        this.publish({ status: "syncing", hosts: checked }, state);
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
          const remote = firstBot ? await account.getBotPushStatus?.(registrationId, firstBot.nodeId, firstBot.botId, signal)
            : firstGroup ? await account.getBotGroupPushStatus?.(registrationId, firstGroup.nodeId, firstGroup.groupId, firstGroup.shared, signal)
              : await account.getHostPushStatus(registrationId, desiredHosts[0]!, signal);
          if (!current()) return false;
          if (remote?.ok && remote.value.channelState === "invalid-token") await native.refreshToken(scopeKey, tokenVersion);
          if (current()) native.retireChannel(scopeKey, channelGeneration);
        } else if (!result.ok && !result.recoverable) native.retireChannel(scopeKey, channelGeneration);
        this.publish({ status: "syncing", hosts: checked }, state);
        return true;
      }
      if (!native.bindChannel(scopeKey, tokenVersion, channelGeneration)) return true;
      this.hostStatus.clear();
      state = await native.getState();
      if (!current()) return false;
    }
    for (const pref of state.botPreferences ?? []) {
      if (!current() || state.scopeKey !== scopeKey) return false;
      if (pref.synced || (pref.kinds.some(isBotTaskPushKind) && (!state.taskPush || !native.matchesBotOpen))) continue;
      await this.applyBot(admission.scope, channelGeneration, pref, signal);
    }
    for (const pref of state.groupPreferences ?? []) {
      if (!current() || state.scopeKey !== scopeKey) return false;
      if (pref.synced) continue;
      await this.applyGroup(admission.scope, channelGeneration, pref, signal);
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
    const retry = [...pending.values()].includes("syncing") || state.preferences.some(preference => !preference.synced)
      || state.botPreferences?.some(p => !p.synced) === true
      || state.groupPreferences?.some(p => !p.synced) === true;
    this.publish({ status: retry ? "syncing" : "active", hosts: pending }, state);
    return retry || retryOpen || pending.size > 0 || botDemand.length > 0 || groupDemand.length > 0;
  }

  private async consumeOpen(admission: Admission, current: () => boolean, authorized: () => boolean, signal: AbortSignal): Promise<boolean> {
    const hostOpen = this.openListener;
    const botOpen = this.botOpenListener;
    const groupOpen = this.groupOpenListener;
    if (!hostOpen && !botOpen && !groupOpen) return false;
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
      const candidateIsGroup = candidate.targetKind === "group" || isBotGroupPushDeliveryId(candidate.deliveryId);
      if (candidateIsGroup) {
        if (!groupOpen || !account.resolveBotPush) continue;
        target = candidate;
        break;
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

    const isGroup = target.targetKind === "group" || isBotGroupPushDeliveryId(target.deliveryId);
    if (isGroup) {
      if (!groupOpen || !account.resolveBotPush) return false;
      const resolved = await account.resolveBotPush(admission.scope.registrationId, target.deliveryId, signal);
      if (!current() || this.groupOpenListener !== groupOpen) return false;
      if (!resolved.ok && resolved.recoverable && resolved.status !== 404) return true;
      if (this.canOpenGroup?.() === false) return true;
      const value = resolved.ok && isBotPushGroupResolveResponse(resolved.value) ? resolved.value : null;
      const matches = value && (native.matchesGroupOpen?.(
        target.scopeKey,
        target.deliveryId,
        value.nodeId,
        value.groupId,
        value.shared,
        value.kind,
        value.eventId,
      ) ?? false);
      if (!await native.ackOpen(target.deliveryId) || !current() || this.groupOpenListener !== groupOpen) return false;
      if (this.opened.size >= 64) this.opened.delete(this.opened.values().next().value!);
      this.opened.add(target.deliveryId);
      if (value && matches && Date.now() < Math.min(target.expiresAt, value.expiresAt)) {
        const expiresAt = Math.min(target.expiresAt, value.expiresAt);
        groupOpen({ ...value, expiresAt }, () => authorized() && this.foreground && this.groupOpenListener === groupOpen && Date.now() < expiresAt);
      } else {
        this.groupOpenFailure?.();
      }
      return false;
    }

    const isBot = target.targetKind === "bot" || isBotPushDeliveryId(target.deliveryId);
    if (isBot) {
      // Bot pushes navigate to BotChatScreen over public WSS and NEVER wait for Tailscale (`routeReady`).
      if (!botOpen || !account.resolveBotPush) return false;
      const resolved = await account.resolveBotPush(admission.scope.registrationId, target.deliveryId, signal);
      if (!current() || this.botOpenListener !== botOpen) return false;
      if (!resolved.ok && resolved.recoverable && resolved.status !== 404) return true;
      if (this.canOpenBot?.() === false) return true;
      const value = resolved.ok && isBotPushBotResolveResponse(resolved.value) ? resolved.value : null;
      const matches = value && (native.matchesBotOpen?.(target.scopeKey, target.deliveryId, value.nodeId, value.botId, value.kind, value.eventId)
        ?? !isBotTaskPushKind(value.kind));
      if (!await native.ackOpen(target.deliveryId) || !current() || this.botOpenListener !== botOpen) return false;
      if (this.opened.size >= 64) this.opened.delete(this.opened.values().next().value!);
      this.opened.add(target.deliveryId);
      if (value && matches && Date.now() < Math.min(target.expiresAt, value.expiresAt)) {
        const expiresAt = Math.min(target.expiresAt, value.expiresAt);
        botOpen({ ...value, expiresAt }, () => authorized() && this.foreground && this.botOpenListener === botOpen && Date.now() < expiresAt);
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

  private publish(snapshot: PlatformPushSnapshot, state?: NativePushState): void {
    this.snapshot = state ? { ...snapshot, nativeStatus: state.status, notifications: state.notificationStatus,
      milestoneStatus: state.milestoneStatus, botPreferences: state.botPreferences,
      groupPreferences: state.groupPreferences, taskPush: state.taskPush } : snapshot;
    for (const listener of this.listeners) listener();
  }
}
