/** Process-resident notification orchestration. No vendor push or execution authority lives here. */
import { sha256 } from "@noble/hashes/sha2.js";
import { CAP_NOTIFICATION_SUBSCRIBE, type ApprovalRequestFrame, type QuestionRequestFrame, type PendingItem, type NotificationCursor, type HostNotificationEvent } from "@dsh-mobile/protocol";
import type { AppClient, ClientEvents } from "../contracts/client.ts";
import type { HostBinding, HostStore } from "../contracts/host.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { DeviceControlApi, DeviceControlRequest } from "../contracts/device-control.ts";
import type { NotificationRuntime, NotificationDestination, NotificationRuntimeSnapshot, HostNotificationPreferences, BackgroundGuideDevice, BackgroundGuideSnapshot, BackgroundGuideStep, BackgroundGuideTarget } from "../contracts/notifications.ts";
import { parsePlatformScope, type PlatformScope, type PlatformRuntimeFence } from "../store/platform-scope.ts";
import { mayExecuteAction } from "./platform-notification-runtime.ts";

export interface PhoneNotification {
  id: string; title: string; body: string; hostId: string; bindingId: string; revision?: string;
  kind: string; sessionId?: string; pendingId?: string; expiresAt?: number;
  actions?: Array<{ id: string; label: string }>;
  /** Asks the current APK to hide shade content. Older APKs ignore it. */
  conceal?: boolean;
  /** Accepted platform scope + runtime generation this notification belongs to (C-09 provenance). */
  scope?: PlatformScope;
  fence?: PlatformRuntimeFence;
}
export interface PhoneNotificationAction {
  eventId: string; id: string; hostId: string; bindingId: string; kind: string; revision?: string;
  sessionId?: string; pendingId?: string; actionId: string; createdAt: number;
  taskId?: string; sourceId?: string;
  /** Scope + generation carried with the action; absent on a legacy/untrusted token (dropped). */
  scope?: PlatformScope;
  fence?: PlatformRuntimeFence;
  bootSignature?: string;
  expiresAt?: number;
  accessRevision?: number;
}

/**
 * The accepted platform binding the notification runtime must gate actions against. Owned by the
 * platform business layer (app-business); injected via createNotificationRuntime options. When
 * `configured()` is false the install is legacy/unconfigured and keeps the old behaviour. When it
 * is true, an action that cannot be bound to the current accepted scope+fence is DROPPED — the JS
 * final check is not allowed to fall back to the legacy route (C-09).
 */
export interface PlatformActionGuard {
  configured(): boolean;
  activeBinding(): { scope: PlatformScope; fence: PlatformRuntimeFence } | null;
  retiredScopeKeys(): ReadonlySet<string>;
}
export interface NotificationPermission {
  granted: boolean; canAskAgain: boolean; channels?: Record<string, boolean>;
  backgroundRestricted?: boolean; batteryOptimizationIgnored?: boolean;
}
export interface NotificationPresenter {
  syncBackgroundState(value: { enabled: boolean; hostNames: string[] }): Promise<{ running: boolean; enabled: boolean }>;
  notificationPermission(): Promise<NotificationPermission>;
  requestNotificationPermission(): Promise<NotificationPermission>;
  openNotificationSettings(): Promise<void>;
  openBackgroundSettings?(): Promise<void>;
  getBackgroundGuide?(): Promise<BackgroundGuideDevice>;
  openBackgroundGuideStep?(step: BackgroundGuideTarget): Promise<void>;
  showNotification(value: PhoneNotification): Promise<void>;
  cancelNotification(id: string): Promise<void>;
  drainNotificationActions(): Promise<PhoneNotificationAction[]>;
  ackNotificationActions(ids: string[]): Promise<void>;
  subscribeActions(listener: () => void): () => void;
}
interface SavedHost { messages: boolean; background: boolean; suspended: boolean; hidePreview?: boolean; cursor?: NotificationCursor; }
interface Entry {
  host: HostBinding; client: AppClient; primary: boolean; generation?: string;
  pending: Map<string, ApprovalRequestFrame | QuestionRequestFrame>; connectedOnce: boolean;
  offlineTimer?: ReturnType<typeof setTimeout>;
  retryTimer?: ReturnType<typeof setTimeout>;
}
interface RecordState { notification: PhoneNotification; fingerprint: string; request?: DeviceControlRequest; pending?: ApprovalRequestFrame | QuestionRequestFrame; }
const STORAGE = "notifications/preferences/v1";
const keyOf = (host: Pick<HostBinding, "hostId" | "bindingId">) => JSON.stringify([host.hostId, host.bindingId]);
const emptySaved = (): SavedHost => ({ messages: false, background: false, suspended: false });
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const bounded = (text: string, n = 600) => text.length > n ? text.slice(0, n - 1) + "…" : text;
const notificationId = (kind: string, identity: string) => kind + ":" + [...sha256(new TextEncoder().encode(identity))].map((n) => n.toString(16).padStart(2, "0")).join("");
const pendingId = (host: HostBinding, id: string) => notificationId("pending", keyOf(host) + ":" + id);
const alive = (p: { answerable: boolean; expiresAt?: number }, now: number) => p.answerable && (p.expiresAt === undefined || p.expiresAt > now);
export function approvalActions(frame: ApprovalRequestFrame): Array<{ id: string; label: string }> {
  const preview = frame.commandText;
  const simple = Boolean(preview && preview.length <= 200 && !frame.diffText && (frame.displayReason ?? frame.reason ?? "").length <= 120 && frame.toolName.length <= 60);
  return [...(simple ? [{ id: "allow", label: "允许本次" }] : []), { id: "reject", label: "拒绝" }];
}
export function questionActions(frame: QuestionRequestFrame): Array<{ id: string; label: string }> {
  const q = frame.questions[0];
  if (frame.questions.length !== 1 || !q || q.multiSelect || q.intent || q.detail || q.question.length > 180 || !q.options?.length || q.options.length > 3 || q.options.some((o) => !o.label || o.label.length > 20 || Boolean(o.description))) return [];
  return q.options.map((o, i) => ({ id: "choice:" + i, label: o.label }));
}

/** Display policy only: vendor settings have no public read API and never become grants. */
export function buildBackgroundGuide(permission?: NotificationPermission, device?: BackgroundGuideDevice): BackgroundGuideSnapshot {
  const names = [device?.manufacturer, device?.brand].filter(Boolean).join(" ").toLowerCase();
  const family: BackgroundGuideSnapshot["family"] = /xiaomi|redmi|poco/.test(names) ? "xiaomi"
    : /huawei|honor/.test(names) ? "huawei" : /oppo|oneplus|realme/.test(names) ? "oppo"
    : /vivo|iqoo/.test(names) ? "vivo" : /samsung/.test(names) ? "samsung" : "generic";
  const status = (value: boolean | undefined): BackgroundGuideStep["status"] => typeof value !== "boolean" ? "unknown" : value ? "enabled" : "restricted";
  const channelsClosed = Object.values(permission?.channels ?? {}).some((enabled) => enabled === false);
  const system: BackgroundGuideStep[] = [
    { id: "notifications", title: "系统通知", status: status(permission ? permission.granted && !channelsClosed : undefined), detail: channelsClosed ? "存在已关闭的通知类别，请到系统通知设置核对。" : "以 Android 当前通知许可和通知类别读数为准。" },
    { id: "background", title: "系统后台运行", status: status(typeof permission?.backgroundRestricted === "boolean" ? !permission.backgroundRestricted : undefined), detail: "仅表示 Android 后台限制读数，不代表厂商自启动已允许。", target: "app_details" },
    { id: "battery", title: "系统电池优化", status: status(permission?.batteryOptimizationIgnored), detail: "不受优化限制仍可能被厂商省电策略或系统回收影响。", target: "battery" },
  ];
  const paths = {
    xiaomi: { title: "小米 / Redmi / POCO · HyperOS / MIUI", auto: "设置 → 应用设置 → 应用管理 → Cetus → 自启动；部分 HyperOS 在“权限 → 后台自启动”，或在手机管家中搜索“自启动”，允许 Cetus。", battery: "设置 → 应用设置 → 应用管理 → Cetus → 省电策略 → 无限制；HyperOS 版本可能显示为“应用电量管理”，可在设置中搜索 Cetus。", recents: "最近任务中长按 Cetus 卡片，选择锁定（部分版本需下拉卡片）。HyperOS/MIUI 路径随版本变化，请以手机显示为准。" },
    huawei: { title: "华为 / 荣耀后台设置", auto: "设置 → 应用和服务（或应用）→ 应用启动管理 → Cetus；关闭自动管理，并按需允许自启动、关联启动和后台活动。", battery: "设置 → 电池 → 应用耗电管理，或 Cetus 应用信息中的电池选项，允许后台活动；不同 HarmonyOS / MagicOS 版本路径可能不同。", recents: "最近任务中下拉 Cetus 卡片锁定；若无此选项，请参考该系统版本的后台管理说明。" },
    oppo: { title: "OPPO / OnePlus / realme 后台设置", auto: "设置 → 应用 → 自启动（或应用管理 → Cetus → 自启动），按需允许 Cetus。", battery: "设置 → 电池 → 应用耗电管理 → Cetus，允许后台活动；ColorOS / OxygenOS / realme UI 名称可能不同。", recents: "最近任务中打开 Cetus 卡片菜单，选择锁定；选项随系统版本变化。" },
    vivo: { title: "vivo / iQOO 后台设置", auto: "设置 → 应用与权限 → 权限管理 → 自启动，或 i管家 → 应用管理，允许 Cetus 自启动。", battery: "设置 → 电池 → 后台耗电管理 → Cetus，选择允许后台高耗电；OriginOS 版本可能使用不同名称。", recents: "最近任务中打开 Cetus 卡片菜单并锁定；若没有锁定选项，请按系统说明操作。" },
    samsung: { title: "三星后台设置", auto: "设置 → 应用程序 → Cetus → 电池，核对是否允许后台活动；部分 One UI 没有独立自启动开关。", battery: "设置 → 电池和设备维护 → 电池 → 后台使用限制，将 Cetus 从休眠/深度休眠移除，按需加入从不休眠应用；应用电池页可选择不受限制。", recents: "最近任务中点击 Cetus 图标，若提供“保持打开”可按需启用；此选项不保证进程永远存活。" },
    generic: { title: "通用 Android 后台设置", auto: "无法识别厂商或当前安装版本未提供机型信息。请在系统设置搜索“自启动”或“后台活动”，查找 Cetus；部分系统没有独立开关。", battery: "长按 Cetus 图标 → 应用信息 → 电池，按需允许后台运行或选择不受限制；也可在系统电池优化列表中查找 Cetus。", recents: "若系统最近任务提供锁定或保持打开选项，可按需启用；具体路径请参考手机厂商说明。" },
  }[family];
  const manual = family === "generic" ? "unknown" : "manual";
  return { family, title: paths.title, system, vendor: [
    { id: "autostart", title: "厂商自启动 / 后台活动", status: manual, detail: paths.auto, target: "autostart" },
    { id: "vendor_battery", title: "厂商省电策略", status: manual, detail: paths.battery, target: "battery" },
    { id: "recents", title: "最近任务保留", status: manual, detail: paths.recents },
  ] };
}

export function createNotificationRuntime(options: {
  primary: AppClient; subscribePrimary(listener: Partial<ClientEvents>): () => void;
  createClient(events: ClientEvents): AppClient; hostStore: HostStore; storage: KeyValueStore;
  presenter: NotificationPresenter; control?: DeviceControlApi; now?: () => number; offlineDelayMs?: number;
  /**
   * Item 19 hook: durably retire the platform notification scope for a revoked
   * host BEFORE this runtime cancels its visible notifications. Cancelling the
   * visible notifications alone is not proof of revocation, so this runs first
   * inside the same serialized queue (see onBindingRevoked). Optional so existing
   * callers keep working; the platform runtime supplies it.
   */
  retirePlatformNotifications?: (host: HostBinding) => Promise<void>;
  /**
   * Accepted platform binding + retirement source for the JS-side LAST check before an action
   * executes (C-09). Optional: absent => legacy/unconfigured install, old behaviour unchanged.
   */
  platform?: PlatformActionGuard;
}): NotificationRuntime {
  const { primary, presenter } = options;
  const retirePlatform = options.retirePlatformNotifications;
  const platform = options.platform;
  const now = options.now ?? Date.now;
  let foreground = true, started = false, disposed = false, backgroundRunning = false, permissionGranted = false;
  let error: string | undefined;
  let permission: NotificationPermission = { granted: false, canAskAgain: false };
  let permissionKnown = false;
  let guideDevice: BackgroundGuideDevice | undefined;
  const applyPermission = (value: NotificationPermission) => { permission = value; permissionGranted = value.granted; permissionKnown = true; };
  const refreshPermission = async () => {
    try { applyPermission(await presenter.notificationPermission()); }
    catch (cause) { permissionKnown = false; permission = { granted: false, canAskAgain: false }; permissionGranted = false; emit(); throw cause; }
    // An optional guide lookup failure cannot invalidate the separately read system status.
    try { guideDevice = await presenter.getBackgroundGuide?.(); } catch { guideDevice = undefined; }
  };
  let hosts: HostBinding[] = [];
  let selectedHostId: string | null = null;
  let saved: Record<string, SavedHost> = {};
  const entries = new Map<string, Entry>();
  const records = new Map<string, RecordState>();
  const listeners = new Set<() => void>();
  const navigation = new Set<(target: NotificationDestination) => void>();
  const queuedNavigation: NotificationDestination[] = [];
  const completed = new Set<string>();
  const backgroundPaused = new Set<string>();
  const actionBusy = new Set<string>();
  let visible: { hostId: string | null; sessionId: string | null } = { hostId: null, sessionId: null };
  let serial: Promise<void> = Promise.resolve();
  let preferenceWrites: Promise<void> = Promise.resolve();
  let actions: Promise<void> = Promise.resolve();
  let controlRefresh: Promise<void> = Promise.resolve();
  const cleanup: Array<() => void> = [];
  const emit = () => { if (!disposed) for (const l of listeners) { try { l(); } catch { /* UI owns its errors. */ } } };
  const enqueue = (fn: () => Promise<void>) => {
    const result = serial.then(async () => { if (!disposed) await fn(); });
    serial = result.catch((e: unknown) => { error = message(e); emit(); });
    return result;
  };
  const preference = (h: HostBinding) => saved[keyOf(h)] ?? emptySaved();
  const persist = () => {
    const value = JSON.stringify(saved);
    const write = preferenceWrites.then(() => options.storage.set(STORAGE, value));
    preferenceWrites = write.catch(() => undefined);
    return write;
  };
  const current = (e: Entry) => entries.get(keyOf(e.host)) === e && e.client.currentHost?.hostId === e.host.hostId && e.client.currentHost.bindingId === e.host.bindingId;
  const eligible = (h: HostBinding) => { const s = preference(h); return !s.suspended && (foreground || (s.background && backgroundRunning)); };
  const notifyEligible = (h: HostBinding) => preference(h).messages && eligible(h) && permissionGranted;
  const navigate = (target: NotificationDestination) => {
    if (!navigation.size) { queuedNavigation.push(target); return; }
    for (const listener of navigation) listener(target);
  };
  async function remove(id: string) { records.delete(id); await presenter.cancelNotification(id); }
  function conceal(value: PhoneNotification): PhoneNotification {
    const host = hosts.find((item) => item.hostId === value.hostId && item.bindingId === value.bindingId);
    if (host === undefined || preference(host).hidePreview !== true) return value;
    return { ...value, title: "Cetus", body: "有一条新通知，打开应用查看", actions: undefined, conceal: true };
  }
  async function show(value: PhoneNotification, silent = false, request?: DeviceControlRequest, pending?: ApprovalRequestFrame | QuestionRequestFrame) {
    value = conceal(value);
    const fingerprint = JSON.stringify(value);
    if (records.size >= 200 && !records.has(value.id)) await remove(records.keys().next().value!);
    if (records.get(value.id)?.fingerprint === fingerprint) return;
    if (disposed) return;
    // Attach the accepted active binding as provenance for a freshly-generated notification on a
    // configured install (callers may also supply it explicitly). Never guess from environment.
    const binding = platform?.configured() ? platform.activeBinding() : null;
    const presented = {
      ...value,
      ...(value.scope === undefined && binding ? { scope: binding.scope } : {}),
      ...(value.fence === undefined && binding ? { fence: binding.fence } : {}),
      revision: notificationId("version", fingerprint),
    };
    await presenter.showNotification(presented);
    records.set(value.id, { notification: presented, fingerprint, ...(request ? { request } : {}), ...(pending ? { pending } : {}) });
  }
  async function clearHost(h: HostBinding) {
    for (const [id, record] of [...records]) if (record.notification.hostId === h.hostId && record.notification.bindingId === h.bindingId) await remove(id);
  }
  function eventsFor(resolve: () => Entry | undefined): ClientEvents {
    return {
      onPhase: () => { void enqueue(reconcile).catch(() => undefined); },
      onEvent() {}, onAssistant() {}, onSubEnd() {}, onResyncRequired() {}, onAssistantRebaseline() {},
      onApproval: (p) => { const e = resolve(); if (e && current(e)) { e.pending.set(p.pendingId, p); void enqueue(() => displayPending(e, p)).catch(() => undefined); } },
      onQuestion: (p) => { const e = resolve(); if (e && current(e)) { e.pending.set(p.pendingId, p); void enqueue(() => displayPending(e, p)).catch(() => undefined); } },
      onInteractionClosed: (p) => { const e = resolve(); if (e && current(e)) { e.pending.delete(p.pendingId); void enqueue(() => remove(pendingId(e.host, p.pendingId))).catch(() => undefined); } },
      onPendingReconciled: (list) => { const e = resolve(); if (e && current(e)) void enqueue(() => mergePending(e, list.items)).catch(() => undefined); },
      onBindingRevoked: () => { const e = resolve(); if (e) { saved[keyOf(e.host)] = { ...preference(e.host), suspended: true }; void enqueue(async () => { if (retirePlatform) await retirePlatform(e.host); await persist(); await clearHost(e.host); await reconcile(); }).catch(() => undefined); } },
      onNotification: (frame) => { const e = resolve(); if (e && current(e)) void enqueue(() => completion(e, frame.event, false)).catch(() => undefined); },
    };
  }
  async function displayPending(e: Entry, p: ApprovalRequestFrame | QuestionRequestFrame) {
    if (actionBusy.has(pendingId(e.host, p.pendingId))) return;
    if (!current(e) || !notifyEligible(e.host) || !alive(p, now())) { await remove(pendingId(e.host, p.pendingId)); return; }
    if (foreground && visible.hostId === e.host.hostId && visible.sessionId === p.sessionId) { await remove(pendingId(e.host, p.pendingId)); return; }
    const approval = p.t === "approval/request";
    const body = approval ? [p.toolName, p.displayReason ?? p.reason, p.commandText, p.diffText ? "包含文件差异，请打开会话核对" : undefined].filter(Boolean).join("\n") : p.questions.map((q) => q.question).join("\n");
    await show({ id: pendingId(e.host, p.pendingId), title: e.host.hostName + (approval ? " · 等待审批" : " · 等待回答"), body: bounded(body), hostId: e.host.hostId, bindingId: e.host.bindingId, sessionId: p.sessionId, pendingId: p.pendingId, kind: approval ? "approval" : "question", ...(p.expiresAt === undefined ? {} : { expiresAt: p.expiresAt }), actions: approval ? approvalActions(p) : questionActions(p) }, false, undefined, p);
  }
  async function mergePending(e: Entry, items: PendingItem[]) {
    if (!current(e)) return;
    const ids = new Set(items.map((p) => p.pendingId));
    for (const id of e.pending.keys()) if (!ids.has(id)) { e.pending.delete(id); await remove(pendingId(e.host, id)); }
    for (const item of items) {
      const p = { ...item, t: item.kind === "approval" ? "approval/request" : "question/request" } as ApprovalRequestFrame | QuestionRequestFrame;
      e.pending.set(p.pendingId, p); await displayPending(e, p);
    }
  }
  async function completion(e: Entry, event: HostNotificationEvent, silent: boolean) {
    if (!current(e)) return;
    const pref = preference(e.host);
    const prior = pref.cursor;
    if (!silent && prior?.hostBootId === event.cursor.hostBootId && prior.seq >= event.cursor.seq) return;
    if (!prior || prior.hostBootId !== event.cursor.hostBootId || prior.seq < event.cursor.seq) {
      saved[keyOf(e.host)] = { ...pref, cursor: event.cursor }; await persist();
    }
    const id = notificationId("completion", keyOf(e.host) + ":" + event.id);
    if (completed.has(id)) return;
    completed.add(id); if (completed.size > 512) completed.delete(completed.values().next().value!);
    if (silent || !notifyEligible(e.host) || (foreground && visible.hostId === e.host.hostId && visible.sessionId === event.sessionId)) return;
    const label = { succeeded: "本轮完成", failed: "本轮失败", error: "本轮因错误终止", cancelled: "本轮已停止", interrupted: "本轮已中断", unknown: "本轮结束，结果待确认" }[event.outcome];
    await show({ id, title: e.host.hostName + " · " + label, body: "会话 " + event.sessionId + " · 点击查看结果", hostId: e.host.hostId, bindingId: e.host.bindingId, sessionId: event.sessionId, kind: "completion" });
  }
  async function ready(e: Entry) {
    const phase = e.client.phase;
    if (phase.kind !== "ready" || !current(e)) return;
    const gen = phase.hostBootId + ":" + phase.generation;
    if (e.generation === gen) return;
    e.generation = gen; e.connectedOnce = true;
    if (e.retryTimer) { clearTimeout(e.retryTimer); e.retryTimer = undefined; }
    try {
    if (e.offlineTimer) { clearTimeout(e.offlineTimer); e.offlineTimer = undefined; }
    await remove(notificationId("offline", keyOf(e.host)));
    if (preference(e.host).messages && e.client.capabilities?.includes(CAP_NOTIFICATION_SUBSCRIBE) && e.client.subscribeNotifications) {
      const value = await e.client.subscribeNotifications(preference(e.host).cursor);
      if (!current(e) || e.generation !== gen) return;
      for (const event of value.events) await completion(e, event, true);
      saved[keyOf(e.host)] = { ...preference(e.host), cursor: value.cursor }; await persist();
    }
    if (current(e) && e.generation === gen) { const list = await e.client.refreshPending(); await mergePending(e, list.items); }
    } catch (cause) {
      if (current(e) && e.generation === gen) {
        e.generation = undefined;
        error = e.host.hostName + ": " + message(cause);
        e.retryTimer = setTimeout(() => { e.retryTimer = undefined; void enqueue(reconcile).catch(() => undefined); }, 2_000);
        (e.retryTimer as unknown as { unref?(): void }).unref?.();
      }
    }
  }
  function armOffline(e: Entry) {
    if (e.offlineTimer || !e.connectedOnce || !notifyEligible(e.host) || ["revoked", "fatal"].includes(e.client.phase.kind)) return;
    e.offlineTimer = setTimeout(() => {
      e.offlineTimer = undefined;
      void enqueue(async () => {
        if (!current(e) || e.client.phase.kind === "ready" || !notifyEligible(e.host)) return;
        await show({ id: notificationId("offline", keyOf(e.host)), title: e.host.hostName + " · 连接中断", body: "正在尝试重新连接；暂时无法确认电脑是否离线。", hostId: e.host.hostId, bindingId: e.host.bindingId, kind: "offline" });
      }).catch(() => undefined);
    }, options.offlineDelayMs ?? 15_000);
    (e.offlineTimer as unknown as { unref?(): void }).unref?.();
  }
  async function reconcile() {
    if (!started || disposed) return;
    const names = hosts.filter((h) => preference(h).background && !preference(h).suspended).map((h) => h.hostName);
    try {
      const state = await presenter.syncBackgroundState({ enabled: names.length > 0, hostNames: names });
      backgroundRunning = state.running;
    } catch (cause) { backgroundRunning = false; error = "后台运行未能启动：" + message(cause); }
    for (const [key, e] of [...entries]) {
      const actual = hosts.find((h) => keyOf(h) === key);
      const isPrimary = actual !== undefined && primary.currentHost?.hostId === actual.hostId && primary.currentHost.bindingId === actual.bindingId;
      if (!actual || e.primary !== isPrimary || (!isPrimary && (!eligible(actual) || (!preference(actual).background && !preference(actual).messages)))) {
        entries.delete(key); if (e.offlineTimer) clearTimeout(e.offlineTimer); if (e.retryTimer) clearTimeout(e.retryTimer);
        if (!e.primary) await e.client.disconnect({ stopReconnect: true, reason: "notification-host-disabled" });
        if (!actual || !preference(e.host).messages || !eligible(e.host)) await clearHost(e.host);
      }
    }
    for (const h of hosts) {
      const pref = preference(h), isPrimary = primary.currentHost?.hostId === h.hostId && primary.currentHost.bindingId === h.bindingId;
      let e = entries.get(keyOf(h));
      if (!e && isPrimary) { e = { host: h, client: primary, primary: true, pending: new Map(), connectedOnce: false }; entries.set(keyOf(h), e); }
      if (!e && !isPrimary && (primary.currentHost !== null || selectedHostId !== h.hostId) && eligible(h) && (pref.messages || pref.background)) {
        let entry: Entry;
        const client = options.createClient(eventsFor(() => entry));
        entry = { host: h, client, primary: false, pending: new Map(), connectedOnce: false }; e = entry;
        entries.set(keyOf(h), e);
        client.setBackgroundEnabled?.(pref.background && backgroundRunning); client.setForeground(foreground);
        // Connection callbacks enqueue behind this reconciliation; never await a second reconcile here.
        void client.connectHost(h).catch((cause: unknown) => { error = h.hostName + ": " + message(cause); emit(); });
      }
      if (!e) continue;
      e.host = h;
      e.client.setBackgroundEnabled?.(pref.background && backgroundRunning && !pref.suspended);
      e.client.setForeground(foreground);
      if (pref.suspended || (!foreground && !eligible(h))) {
        if (e.primary && !pref.suspended) backgroundPaused.add(keyOf(h));
        if (pref.suspended) backgroundPaused.delete(keyOf(h));
        if (e.offlineTimer) { clearTimeout(e.offlineTimer); e.offlineTimer = undefined; }
        e.generation = undefined;
        if (e.client.phase.kind !== "offline") await e.client.disconnect({ stopReconnect: true, reason: pref.suspended ? "user-suspended" : "background-disabled" });
        await clearHost(h); continue;
      }
      if (foreground && !pref.suspended && backgroundPaused.delete(keyOf(h)) && e.client.phase.kind === "offline") void e.client.connectHost(h).catch((cause: unknown) => { error = message(cause); emit(); });
      if (!pref.messages) { await clearHost(h); await e.client.unsubscribeNotifications?.(); }
      if (e.client.phase.kind === "ready") await ready(e);
      else { e.generation = undefined; armOffline(e); }
    }
    emit();
  }
  async function syncControl() {
    if (!options.control || disposed) return;
    const snapshot = await options.control.snapshot();
    const active = new Set<string>();
    for (const request of snapshot.requests) {
      const id = notificationId("control", request.requestId);
      if (request.state !== "pending" || Date.parse(request.deadlineAt) <= now()) continue;
      const source = snapshot.sources.find((s) => s.sourceId === request.sourceId);
      const h = hosts.find((h) => "host:" + h.hostId + ":" + h.bindingId === request.sourceId);
      if (h && !notifyEligible(h)) continue;
      if (!permissionGranted || (foreground && visible.sessionId === "@device_control")) continue;
      active.add(id);
      const body = [request.taskSummary, request.resolvedResource?.displayName ?? request.targetSummary, request.resolvedResource?.identitySummary, "请求：" + request.actions.join("、"), request.dataDestination].filter(Boolean).join("\n");
      const canAllow = body.length <= 600 && !request.needsSelection && !request.selectionChanged && Boolean(request.resolvedResource) && !request.actions.includes("delete");
      await show({ id, title: (source?.displayName ?? "Cetus") + " · 手机权限待授权", body: bounded(body), hostId: h?.hostId ?? "", bindingId: h?.bindingId ?? "", kind: "control", pendingId: request.requestId, expiresAt: Date.parse(request.deadlineAt), actions: [...(canAllow ? [{ id: "allow", label: "允许本次" }] : []), { id: "reject", label: "拒绝" }] }, false, request);
    }
    for (const [id, r] of [...records]) if (r.notification.kind === "control" && !active.has(id)) await remove(id);
  }
  const scheduleControl = () => { controlRefresh = controlRefresh.then(syncControl).catch((e: unknown) => { error = message(e); emit(); }); };
  async function processAction(action: PhoneNotificationAction) {
    if (action.kind === "background-stopped") {
      backgroundRunning = false;
      for (const h of hosts) if (preference(h).background) saved[keyOf(h)] = { ...preference(h), suspended: true };
      error = "后台运行已停止，请在电脑设置中重新连接";
      await persist(); await enqueue(reconcile); await presenter.ackNotificationActions([action.eventId]); return;
    }
    if (action.kind === "control-stopped" && action.taskId) { await options.control?.stopTask(action.taskId); await presenter.ackNotificationActions([action.eventId]); return; }
    if (action.scope !== undefined || action.fence !== undefined) {
      // A native-validated action is single-use. Only an open can reach the platform navigator.
      await presenter.ackNotificationActions([action.eventId]);
      const scope = parsePlatformScope(action.scope);
      const fence = action.fence;
      if (!disposed && action.actionId === "open" && scope.ok && fence && action.bootSignature
        && typeof fence.bootId === "string" && fence.bootId.length > 0
        && Number.isSafeInteger(fence.connectionGeneration) && fence.connectionGeneration >= 0
        && Number.isSafeInteger(fence.taskGeneration) && fence.taskGeneration >= 0
        && action.hostId === scope.scope.hostId && action.bindingId === scope.scope.bindingId
        && action.sessionId && action.expiresAt !== undefined && Number.isSafeInteger(action.expiresAt) && action.expiresAt > now()
        && (action.accessRevision === undefined || (Number.isSafeInteger(action.accessRevision) && action.accessRevision >= 0))) {
        navigate({ platform: { scope: scope.scope, fence, sessionId: action.sessionId,
          accessRevision: action.accessRevision, expiresAt: action.expiresAt } });
      }
      return;
    }
    const h = hosts.find((h) => h.hostId === action.hostId && h.bindingId === action.bindingId);
    const local = action.kind === "control" && !action.hostId && !action.bindingId;
    if ((!h && !local) || action.createdAt > now() + 60_000 || action.createdAt < now() - 24 * 60 * 60_000) { await presenter.cancelNotification(action.id); await presenter.ackNotificationActions([action.eventId]); return; }
    if (action.actionId === "open") {
      navigate({ ...(h ? { hostId: h.hostId, bindingId: h.bindingId } : {}), ...(action.sessionId ? { sessionId: action.sessionId } : {}), screen: action.kind === "control" ? "device_control" : action.kind === "offline" ? "host_detail" : action.sessionId ? "session" : "pending", ...(action.pendingId ? { requestId: action.pendingId } : {}) });
      await presenter.ackNotificationActions([action.eventId]); return;
    }
    // LAST check before business executes (C-09): on a configured install the action must bind to
    // the CURRENT accepted scope + fence and be un-retired, else DROP it — no current-account
    // business, no credential read, no stale action. A legacy (unconfigured/untagged) token that
    // reaches here is dropped too, never run against whatever account is active now.
    if (platform?.configured()) {
      const binding = platform.activeBinding();
      const decision = mayExecuteAction(binding?.scope, binding?.fence, action, { retiredScopeKeys: platform.retiredScopeKeys(), now: now() });
      if (decision.decision === "drop") { await presenter.cancelNotification(action.id); await presenter.ackNotificationActions([action.eventId]); return; }
    }
    const record = records.get(action.id);
    if (record && action.revision !== record.notification.revision) { await presenter.ackNotificationActions([action.eventId]); return; }
    if (!record || !record.notification.actions?.some((v) => v.id === action.actionId) || (record.notification.expiresAt !== undefined && record.notification.expiresAt <= now())) {
      await presenter.cancelNotification(action.id); await presenter.ackNotificationActions([action.eventId]); return;
    }
    if (actionBusy.has(action.id)) { await presenter.ackNotificationActions([action.eventId]); return; }
    const original = record.notification;
    actionBusy.add(action.id);
    try {
      await show({ ...original, body: "正在处理…", actions: [] });
      if (action.kind === "control" && record.request && options.control) {
        const req = record.request;
        const snapshot = await options.control.snapshot();
        const live = snapshot.requests.find((r) => r.requestId === req.requestId && r.sourceId === req.sourceId && r.taskId === req.taskId && r.selectionRevision === req.selectionRevision && r.state === "pending" && Date.parse(r.deadlineAt) > now());
        if (!live || JSON.stringify([live.actions, live.resolvedResource, live.targetSummary, live.taskSummary, live.dataDestination]) !== JSON.stringify([req.actions, req.resolvedResource, req.targetSummary, req.taskSummary, req.dataDestination]) || (action.actionId === "allow" && (live.needsSelection || live.selectionChanged || !live.resolvedResource || live.actions.includes("delete")))) throw new Error("授权已变化或过期，请打开 App 核对");
        const result = await options.control.decideRequest({ requestId: live.requestId, selectionRevision: live.selectionRevision, decision: action.actionId === "allow" ? "approved" : "denied", acceptSelectionChange: false });
        if (result.state !== "approved" && result.state !== "denied") throw new Error("请求未完成，请打开 App 核对");
        await remove(action.id);
      } else if (h) {
        const entry = entries.get(keyOf(h));
        if (!entry || !current(entry) || entry.client.phase.kind !== "ready" || !eligible(h)) throw new Error("电脑连接不可用，请打开会话处理");
        const connectionScope = entry.client.phase;
        const list = await entry.client.refreshPending();
        const refreshedScope = entry.client.phase;
        if (!current(entry) || refreshedScope.kind !== "ready" || connectionScope.kind !== "ready" || refreshedScope.generation !== connectionScope.generation || refreshedScope.hostBootId !== connectionScope.hostBootId || !eligible(h) || !preference(h).messages) throw new Error("连接或授权已变化，请打开会话核对");
        const live = list.items.find((r) => r.pendingId === action.pendingId && r.sessionId === action.sessionId && alive(r, now()));
        if (!live) { await remove(action.id); return; }
        let result;
        if (live.kind === "approval" && (action.actionId === "allow" || action.actionId === "reject")) {
          const frame = { ...live, t: "approval/request" } as ApprovalRequestFrame;
          if (record.pending?.t !== "approval/request" || JSON.stringify([frame.toolName, frame.commandText, frame.diffText, frame.displayReason, frame.reason]) !== JSON.stringify([record.pending.toolName, record.pending.commandText, record.pending.diffText, record.pending.displayReason, record.pending.reason])) throw new Error("审批内容已变化，请打开会话核对");
          if (action.actionId === "allow" && !approvalActions(frame).some((a) => a.id === "allow")) throw new Error("审批内容已变化，请打开会话核对");
          result = await entry.client.answerApproval(live.pendingId, action.actionId === "allow" ? "allowed-once" : "rejected");
        } else if (live.kind === "question" && action.actionId.startsWith("choice:")) {
          const frame = { ...live, t: "question/request" } as QuestionRequestFrame;
          const index = Number(action.actionId.slice(7));
          if (!questionActions(frame).some((a) => a.id === action.actionId) || JSON.stringify(frame.questions) !== JSON.stringify(record.pending?.t === "question/request" ? record.pending.questions : [])) throw new Error("问题已变化，请打开会话核对");
          result = await entry.client.answerQuestion(live.pendingId, [{ id: frame.questions[0]!.id, selected: [frame.questions[0]!.options![index]!.label] }]);
        } else throw new Error("此操作需在会话内处理");
        if (records.has(action.id)) {
          if (result.settleState === "settled") await remove(action.id);
          else await show({ ...original, body: "已提交，等待电脑确认", actions: [] });
        }
      }
    } catch (e) {
      if (records.has(action.id)) await show({ ...original, body: bounded(message(e)), actions: [] }).catch(() => undefined);
    } finally {
      actionBusy.delete(action.id);
      await presenter.ackNotificationActions([action.eventId]);
    }
  }
  function drain() {
    actions = actions.then(async () => {
      if (!started || disposed) return;
      for (const action of await presenter.drainNotificationActions()) await processAction(action);
    }).catch((e: unknown) => { error = message(e); emit(); });
  }
  const runtime: NotificationRuntime = {
    snapshot(): NotificationRuntimeSnapshot { return { supported: true, permissionGranted, backgroundRunning, channels: permission.channels, backgroundRestricted: permission.backgroundRestricted, batteryOptimizationIgnored: permission.batteryOptimizationIgnored, backgroundGuide: buildBackgroundGuide(permissionKnown ? permission : undefined, guideDevice), hosts: hosts.map((h) => ({ ...preference(h), hostId: h.hostId, bindingId: h.bindingId, hostName: h.hostName, connected: entries.get(keyOf(h))?.client.phase.kind === "ready", completionSupported: entries.get(keyOf(h))?.client.capabilities?.includes(CAP_NOTIFICATION_SUBSCRIBE) ?? false })), ...(error ? { error } : {}) }; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async start() {
      if (started || disposed) return;
      const raw = await options.storage.get(STORAGE);
      if (raw !== null) {
        try {
          const value: unknown = JSON.parse(raw);
          if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid preferences");
          const parsed: Record<string, SavedHost> = {};
          for (const [key, row] of Object.entries(value)) {
            if (!row || typeof row !== "object" || typeof row.messages !== "boolean" || typeof row.background !== "boolean" || (row.suspended !== undefined && typeof row.suspended !== "boolean") || (row.hidePreview !== undefined && typeof row.hidePreview !== "boolean")) throw new Error("invalid host preferences");
            parsed[key] = { messages: row.messages, background: row.background, suspended: row.suspended === true, hidePreview: row.hidePreview === true, ...(row.cursor && typeof row.cursor.hostBootId === "string" && Number.isSafeInteger(row.cursor.seq) && row.cursor.seq >= 0 ? { cursor: row.cursor } : {}) };
          }
          saved = parsed;
        } catch { error = "无法读取通知与连接偏好，已停止自动连接"; emit(); throw new Error(error); }
      }
      await refreshPermission();
      hosts = await options.hostStore.list(); selectedHostId = await options.hostStore.getCurrentHostId?.() ?? null; started = true;
      const primaryEvents = eventsFor(() => { const host = primary.currentHost; return host ? entries.get(keyOf(host)) : undefined; });
      cleanup.push(options.subscribePrimary(primaryEvents), presenter.subscribeActions(drain));
      if (options.control) cleanup.push(options.control.subscribe(scheduleControl));
      await enqueue(reconcile); scheduleControl(); drain();
    },
    async refreshHosts() {
      if (!started) return;
      hosts = await options.hostStore.list(); selectedHostId = await options.hostStore.getCurrentHostId?.() ?? null; await refreshPermission();
      const valid = new Set(hosts.map(keyOf)); for (const key of Object.keys(saved)) if (!valid.has(key)) delete saved[key];
      await persist(); await enqueue(reconcile); scheduleControl(); drain();
    },
    async setHostPreferences(hostId, patch) {
      if (!started || disposed) throw new Error("通知与连接设置尚未成功加载，请重试初始化");
      for (const value of Object.values(patch)) if (typeof value !== "boolean") throw new Error("连接设置必须为开关值");
      const h = hosts.find((h) => h.hostId === hostId); if (!h) throw new Error("电脑配对已失效");
      saved[keyOf(h)] = { ...preference(h), ...patch }; await persist();
      const entry = entries.get(keyOf(h)); if (entry) entry.generation = undefined;
      await enqueue(reconcile); scheduleControl();
    },
    async requestPermission() { applyPermission(await presenter.requestNotificationPermission()); await enqueue(reconcile); scheduleControl(); emit(); return permissionGranted; },
    openSettings: () => presenter.openNotificationSettings(),
    openBackgroundSettings: () => presenter.openBackgroundSettings?.() ?? Promise.reject(new Error("当前安装版本不支持打开省电设置")),
    async openBackgroundGuideStep(step) {
      if (!["autostart", "battery", "app_details"].includes(step)) throw new Error("未知后台设置入口");
      if (presenter.openBackgroundGuideStep) await presenter.openBackgroundGuideStep(step);
      else if (step === "battery" && presenter.openBackgroundSettings) await presenter.openBackgroundSettings();
      else await presenter.openNotificationSettings();
      // Launching a page is not proof of any permission or vendor toggle change.
    },
    setForeground(value) {
      foreground = value; primary.setForeground(value);
      void enqueue(async () => { await refreshPermission(); await reconcile(); }).catch(() => undefined);
      scheduleControl(); drain();
    },
    setVisibleSession(hostId, sessionId) { visible = { hostId, sessionId }; void enqueue(async () => { for (const e of entries.values()) for (const p of e.pending.values()) await displayPending(e, p); }).catch(() => undefined); scheduleControl(); },
    async suspendHost(hostId) { const h = hosts.find((h) => h.hostId === hostId); if (!h) return; saved[keyOf(h)] = { ...preference(h), suspended: true }; await persist(); await enqueue(reconcile); },
    async resumeHost(hostId) { if (!started || disposed) throw new Error("通知与连接设置尚未成功加载，请重试初始化"); const h = hosts.find((h) => h.hostId === hostId); if (!h) return; saved[keyOf(h)] = { ...preference(h), suspended: false }; await persist(); await enqueue(reconcile); },
    subscribeNavigation(listener) { navigation.add(listener); for (const target of queuedNavigation.splice(0)) listener(target); return () => navigation.delete(listener); },
    dispose() {
      disposed = true; for (const f of cleanup) f();
      for (const e of entries.values()) { if (e.offlineTimer) clearTimeout(e.offlineTimer); if (e.retryTimer) clearTimeout(e.retryTimer); if (!e.primary) void e.client.disconnect({ stopReconnect: true }); }
      primary.setBackgroundEnabled?.(false); entries.clear(); listeners.clear(); navigation.clear();
      void presenter.syncBackgroundState({ enabled: false, hostNames: [] }).catch(() => undefined);
    },
  };
  return runtime;
}
