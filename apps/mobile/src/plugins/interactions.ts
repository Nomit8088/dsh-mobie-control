import type { PluginInteractionEffect, PluginInteractionValues, PluginInteractionView } from "@dsh-mobile/protocol";
import type { AppClient } from "../contracts/client.ts";
import { makeRequestId } from "../store/logic.ts";

export interface InteractionOwner {
  scope: string;
  sessionId: string;
  client: AppClient;
  draftRevision: number;
  /** Original tap deadline, never renewed by an RPC or effect. */
  tapExpiresAt?: number;
  /** Cancelling retired leases must never follow a repointed client to another host. */
  isConnectionCurrent?(): boolean;
}
export interface InteractionSnapshot {
  loading: boolean;
  views: readonly PluginInteractionView[];
  consumed: readonly string[];
  busyViewId?: string;
  message?: string;
}
/** A panel owns its leases and original taps; returning to the same route starts a new owner. */
export class PluginInteractionSession {
  private owner: InteractionOwner | null = null;
  private epoch = 0;
  private disposed = false;
  private foreground = true;
  setForeground(value: boolean): void { this.foreground = value; this.sync(); }
  private snapshot: InteractionSnapshot = { loading: false, views: [], consumed: [] };
  private readonly listeners = new Set<() => void>();
  constructor(private readonly options: {
    readOwner(): InteractionOwner | null;
    applyEffect(effect: PluginInteractionEffect, owner: InteractionOwner): void;
    onRetire?(): void;
    now?: () => number;
    id?: () => string;
  }) {}
  getSnapshot = (): InteractionSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private publish(value: InteractionSnapshot): void {
    if (this.disposed) return;
    this.snapshot = value;
    for (const listener of this.listeners) listener();
  }
  sync(): void {
    if (this.disposed) return;
    const next = this.foreground ? this.options.readOwner() : null;
    if (this.owner?.scope === next?.scope && this.owner?.client === next?.client) return;
    this.cancelLeases(this.owner, this.snapshot.views);
    this.options.onRetire?.();
    this.epoch++;
    this.owner = next;
    this.publish({ loading: false, views: [], consumed: [] });
  }
  private current(owner: InteractionOwner, epoch: number): boolean {
    this.sync();
    return !this.disposed && this.epoch === epoch && this.owner?.scope === owner.scope && this.owner.client === owner.client;
  }
  async load(): Promise<void> {
    this.sync();
    const owner = this.owner;
    if (this.disposed || !owner || this.snapshot.loading || this.snapshot.busyViewId) return;
    if (!owner.client.pluginInteractions || !owner.client.capabilities?.includes("plugin/interactions/v1")) {
      this.publish({ loading: false, views: [], consumed: [], message: "当前电脑未提供插件交互，请更新 bridge。" });
      return;
    }
    const epoch = this.epoch;
    this.publish({ loading: true, views: [], consumed: [] });
    try {
      if (!this.current(owner, epoch)) return;
      const result = await owner.client.pluginInteractions(owner.sessionId);
      if (!this.current(owner, epoch)) return;
      this.publish({ loading: false, views: result.views, consumed: [], ...(result.views.length ? {} : { message: "当前会话没有插件提供的交互卡片。" }) });
    } catch {
      if (this.current(owner, epoch)) this.publish({ loading: false, views: [], consumed: [], message: "无法读取插件卡片，请确认连接后刷新。" });
    }
  }
  async invoke(view: PluginInteractionView, actionId: string, values: PluginInteractionValues): Promise<void> {
    this.sync();
    const owner = this.owner;
    const now = this.options.now ?? Date.now;
    if (this.disposed || !owner || !owner.client.invokePluginInteraction || this.snapshot.loading || this.snapshot.busyViewId ||
        this.snapshot.consumed.includes(view.viewId) || !this.snapshot.views.includes(view)) return;
    if (!Number.isFinite(view.expiresAt) || now() >= view.expiresAt) {
      this.publish({ ...this.snapshot, message: "卡片已过期，请刷新后重新操作。" }); return;
    }
    const epoch = this.epoch;
    const startedAt = now();
    const draftRevision = this.options.readOwner()?.draftRevision;
    this.publish({ ...this.snapshot, consumed: [...this.snapshot.consumed, view.viewId], busyViewId: view.viewId, message: "正在提交…" });
    try {
      const requestId = (this.options.id ?? makeRequestId)();
      if (!this.current(owner, epoch)) return;
      const result = await owner.client.invokePluginInteraction({ sessionId: owner.sessionId, viewId: view.viewId,
        token: view.token, actionId, values, requestId });
      if (!this.current(owner, epoch)) return;
      const { busyViewId: _busy, ...rest } = this.snapshot;
      if (result.status === "unknown") {
        this.publish({ ...rest, message: "操作结果未知，可能已经生效。请核对实际状态，不要重复提交。" }); return;
      }
      this.publish({ ...rest, message: "已提交。再次操作前请刷新卡片。" });
      for (const effect of result.effects) {
        const age = now() - startedAt;
        if (!this.current(owner, epoch) || !Number.isFinite(age) || age < 0 || age > 3000) break;
        if (effect.type === "insert" && this.options.readOwner()?.draftRevision !== draftRevision) {
          this.publish({ ...this.snapshot, message: "操作已完成；草稿已修改，未填入返回文字。" }); continue;
        }
        if (effect.type === "refresh") { await this.load(); break; }
        this.options.applyEffect(effect, { ...owner, draftRevision: draftRevision ?? owner.draftRevision, tapExpiresAt: startedAt + 3000 });
      }
    } catch {
      if (!this.current(owner, epoch)) return;
      const { busyViewId: _busy, ...rest } = this.snapshot;
      this.publish({ ...rest, message: "提交未能确认，可能已经生效。请核对状态；不会自动重试。" });
    }
  }
  private cancelLeases(owner: InteractionOwner | null, views: readonly PluginInteractionView[]): void {
    if (!owner?.client.cancelPluginInteraction) return;
    const current = owner.isConnectionCurrent ? owner.isConnectionCurrent() : this.options.readOwner()?.client === owner.client;
    if (!current) return;
    for (const view of views) {
      try { void owner.client.cancelPluginInteraction({ sessionId: owner.sessionId, viewId: view.viewId, token: view.token }).catch(() => undefined); } catch { /* Best effort; retirement never waits on a peer. */ }
    }
  }
  dispose(): void {
    if (this.disposed) return;
    // Cancellation is best effort and only uses the still-current connection.
    this.sync();
    const owner = this.owner;
    this.cancelLeases(owner, this.snapshot.views);
    this.options.onRetire?.();
    this.disposed = true; this.epoch++; this.owner = null; this.listeners.clear();
  }
}
