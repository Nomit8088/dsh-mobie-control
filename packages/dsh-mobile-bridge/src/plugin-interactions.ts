/** Trusted in-process plugin registration and single-use, connection-scoped phone cards. */
import { randomBytes } from "node:crypto";
import { BridgeError } from "@dsh-mobile/protocol";
import {
  PLUGIN_INTERACTION_LIMITS as L, parsePluginInteractionEffects, parsePluginInteractionFields,
  parsePluginInteractionsCancelArgs, parsePluginInteractionsInvokeArgs, parsePluginInteractionsListArgs,
  parsePluginInteractionsListValue, validatePluginInteractionValues,
  type PluginInteractionEffect, type PluginInteractionField, type PluginInteractionValues,
  type PluginInteractionView, type PluginInteractionsInvokeValue, type PluginInteractionsListValue,
} from "@dsh-mobile/protocol";

/** Pass the registering plugin's own Cordis ctx, so unloading it retires its cards and work. */
export interface PluginInteractionRegistrationContext { effect(effect: () => () => void, label?: string): unknown }
export interface PluginInteractionDefinition {
  sessionId: string;
  pluginId: string;
  title: string;
  text?: string;
  actions: { id: string; label: string; fields?: PluginInteractionField[] }[];
  invoke(input: { actionId: string; values: PluginInteractionValues }, event: { sessionId: string; deviceId: string; signal: AbortSignal }): PluginInteractionEffect[] | Promise<PluginInteractionEffect[]>;
}
/** New bridge-provided service; this is not a built-in DSH native-action API. */
export interface MobileInteractionsService { readonly version: 1; register(caller: PluginInteractionRegistrationContext, definition: PluginInteractionDefinition): () => void }
export interface PluginInteractionOwner {
  deviceId: string;
  /** Exact authenticated transport instance, not a client-supplied connection id. */
  connection: object;
  /** Rechecks connection/binding/role and this request's session access. May throw. */
  assertCurrent(): void;
}
interface Registration { definition: PluginInteractionDefinition; alive: boolean }
interface Receipt { requestId: string; fingerprint: string; promise: Promise<PluginInteractionsInvokeValue> }
interface Lease {
  view: PluginInteractionView;
  sessionId: string;
  owner: PluginInteractionOwner;
  registration: Registration;
  actionIds: Map<string, string>;
  controller: AbortController;
  available: boolean;
  retired: boolean;
  receipt?: Receipt;
  timer: ReturnType<typeof setTimeout>;
}
const token = (): string => randomBytes(24).toString("base64url");
const fail = (code: string): never => { throw new BridgeError(code); };

export class PluginActionRegistry {
  readonly service: MobileInteractionsService;
  private readonly registrations = new Set<Registration>();
  private readonly leases = new Map<string, Lease>();
  private stopped = false;
  private readonly now: () => number;
  private readonly handlerMs: number;
  constructor(now: () => number = Date.now, handlerMs: number = L.handlerMs) {
    this.now = now; this.handlerMs = handlerMs;
    this.service = Object.freeze({ version: 1 as const, register: (caller: PluginInteractionRegistrationContext, definition: PluginInteractionDefinition) => this.register(caller, definition) });
  }
  private register(caller: PluginInteractionRegistrationContext, definition: PluginInteractionDefinition): () => void {
    if (this.stopped) return fail("plugin/unavailable");
    if (typeof caller?.effect !== "function" || typeof definition?.invoke !== "function") return fail("plugin/invalid-params");
    parsePluginInteractionsListArgs({ sessionId: definition.sessionId });
    if (!Array.isArray(definition.actions)) return fail("plugin/invalid-params");
    const ids = new Set<string>();
    const actions = definition.actions.map(action => {
      if (!action || typeof action.id !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(action.id) || ids.has(action.id)) return fail("plugin/invalid-params");
      ids.add(action.id);
      return { id: action.id, label: action.label, ...(action.fields === undefined ? {} : { fields: parsePluginInteractionFields(action.fields) }) };
    });
    // Parse an equivalent wire view, without trusting arbitrary provider view properties.
    const checked = parsePluginInteractionsListValue({ views: [{ viewId: token(), token: token(), expiresAt: 0, pluginId: definition.pluginId, title: definition.title, ...(definition.text === undefined ? {} : { text: definition.text }), actions: actions.map(a => ({ actionId: token(), label: a.label, ...(a.fields === undefined ? {} : { fields: a.fields }) })) }] }).views[0]!;
    if (this.registrations.size >= L.registrations || [...this.registrations].filter(r => r.definition.sessionId === definition.sessionId).length >= L.views) return fail("plugin/limit");
    const registration: Registration = { alive: true, definition: { sessionId: definition.sessionId, pluginId: checked.pluginId, title: checked.title, ...(checked.text === undefined ? {} : { text: checked.text }), actions, invoke: definition.invoke } };
    let installed = false;
    const off = () => {
      if (!registration.alive) return;
      registration.alive = false; this.registrations.delete(registration);
      for (const lease of this.leases.values()) if (lease.registration === registration) this.retire(lease);
    };
    caller.effect(() => { if (this.stopped || !registration.alive) return off; installed = true; this.registrations.add(registration); return off; }, "mobileInteractions.register");
    if (!installed) { off(); return fail("plugin/unavailable"); }
    return off;
  }
  private sweep(): void {
    const now = this.now();
    for (const [id, lease] of this.leases) {
      if (now >= lease.view.expiresAt) this.retire(lease);
      if (now >= lease.view.expiresAt + L.receiptMs) { clearTimeout(lease.timer); this.leases.delete(id); }
    }
  }
  private retire(lease: Lease): void { lease.available = false; lease.retired = true; lease.controller.abort(); }
  private current(owner: PluginInteractionOwner, lease?: Lease): void {
    try { owner.assertCurrent(); } catch (error) {
      if (lease && lease.owner.connection === owner.connection && lease.owner.deviceId === owner.deviceId) this.retire(lease);
      throw error;
    }
    if (this.stopped) return fail("plugin/unavailable");
    if (lease && (lease.owner.connection !== owner.connection || lease.owner.deviceId !== owner.deviceId || lease.retired || !lease.registration.alive || this.now() >= lease.view.expiresAt)) {
      // A forged owner must not be able to cancel a legitimate owner's invocation.
      if (lease.owner.connection === owner.connection && lease.owner.deviceId === owner.deviceId) this.retire(lease);
      return fail("plugin/view-expired");
    }
  }
  list(owner: PluginInteractionOwner, input: unknown): PluginInteractionsListValue {
    const { sessionId } = parsePluginInteractionsListArgs(input);
    this.current(owner); this.sweep();
    const registrations = [...this.registrations].filter(r => r.alive && r.definition.sessionId === sessionId);
    const old = [...this.leases.values()].filter(l => l.owner.connection === owner.connection && l.owner.deviceId === owner.deviceId && l.sessionId === sessionId);
    // Preserve consumed receipts as tombstones; refresh never revives their authority.
    for (const lease of old) {
      this.retire(lease);
      if (!lease.receipt) { clearTimeout(lease.timer); this.leases.delete(lease.view.viewId); }
    }
    if (this.leases.size + registrations.length > L.leases) return fail("plugin/limit");
    const views = registrations.map(registration => {
      const d = registration.definition, actionIds = new Map<string, string>();
      const view: PluginInteractionView = { viewId: token(), token: token(), expiresAt: this.now() + L.leaseMs, pluginId: d.pluginId, title: d.title, ...(d.text === undefined ? {} : { text: d.text }), actions: d.actions.map(a => { const actionId = token(); actionIds.set(actionId, a.id); return { actionId, label: a.label, ...(a.fields === undefined ? {} : { fields: a.fields }) }; }) };
      const controller = new AbortController();
      const timer = setTimeout(() => { const lease = this.leases.get(view.viewId); if (lease) this.retire(lease); }, L.leaseMs);
      timer.unref?.();
      const lease: Lease = { view, sessionId, owner, registration, actionIds, controller, available: true, retired: false, timer };
      this.leases.set(view.viewId, lease);
      return view;
    });
    // Deep clone at the trust boundary: consumers cannot edit the execution schema in memory.
    return parsePluginInteractionsListValue({ views });
  }
  private lookup(owner: PluginInteractionOwner, args: { sessionId: string; viewId: string; token: string }): Lease {
    this.current(owner); this.sweep();
    const lease = this.leases.get(args.viewId);
    if (!lease || lease.sessionId !== args.sessionId || lease.view.token !== args.token) return fail("plugin/view-expired");
    this.current(owner, lease); return lease;
  }
  async invoke(owner: PluginInteractionOwner, input: unknown): Promise<PluginInteractionsInvokeValue> {
    const args = parsePluginInteractionsInvokeArgs(input), lease = this.lookup(owner, args);
    const internalId = lease.actionIds.get(args.actionId);
    const action = lease.registration.definition.actions.find(a => a.id === internalId);
    if (!action) return fail("plugin/invalid-params");
    const values = validatePluginInteractionValues(action.fields ?? [], args.values ?? {});
    const fingerprint = JSON.stringify([args.actionId, Object.entries(values).sort(([a], [b]) => a.localeCompare(b))]);
    if (lease.receipt) {
      if (lease.receipt.requestId !== args.requestId) return fail("plugin/view-consumed");
      if (lease.receipt.fingerprint !== fingerprint) return fail("plugin/request-conflict");
      try { const result = await lease.receipt.promise; this.current(owner, lease); return structuredClone(result); }
      catch (error) { this.current(owner, lease); throw error; }
    }
    if (!lease.available) return fail("plugin/view-expired");
    const running = [...this.leases.values()].filter(l => l.receipt && !l.controller.signal.aborted);
    if (running.length >= 16 || running.filter(l => l.owner.connection === owner.connection).length >= 4) return fail("plugin/limit");
    lease.available = false;
    // Install the receipt before any plugin code (including its synchronous prefix) runs.
    const promise = Promise.resolve().then(() => this.run(owner, lease, internalId!, values));
    lease.receipt = { requestId: args.requestId, fingerprint, promise };
    const result = await promise;
    this.current(owner, lease);
    return structuredClone(result);
  }
  private async run(owner: PluginInteractionOwner, lease: Lease, actionId: string, values: PluginInteractionValues): Promise<PluginInteractionsInvokeValue> {
    this.current(owner, lease);
    const deadline = this.now() + this.handlerMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_, reject) => { onAbort = () => reject(new BridgeError("plugin/view-expired")); lease.controller.signal.addEventListener("abort", onAbort, { once: true }); });
      const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), this.handlerMs); });
      const work = Promise.resolve().then(() => {
        this.current(owner, lease);
        return lease.registration.definition.invoke({ actionId, values }, { sessionId: lease.sessionId, deviceId: owner.deviceId, signal: lease.controller.signal });
      });
      const result = await Promise.race([work, timeout, cancelled]);
      this.current(owner, lease);
      if (result === "timeout" || this.now() >= deadline) return { status: "unknown", effects: [] };
      try { return { status: "completed", effects: parsePluginInteractionEffects(result) }; }
      catch { return fail("plugin/handler-failed"); }
    } catch (error) {
      this.current(owner, lease);
      if (error instanceof BridgeError && error.code === "plugin/handler-failed") throw error;
      // A provider may have performed its action before failing. Keep the consumed receipt.
      return { status: "unknown", effects: [] };
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) lease.controller.signal.removeEventListener("abort", onAbort);
      lease.controller.abort();
    }
  }
  cancel(owner: PluginInteractionOwner, input: unknown): { cancelled: true } { const args = parsePluginInteractionsCancelArgs(input); this.retire(this.lookup(owner, args)); return { cancelled: true }; }
  revokeConnection(connection: object): void { for (const lease of this.leases.values()) if (lease.owner.connection === connection) this.retire(lease); }
  revokeSession(sessionId: string): void { for (const lease of this.leases.values()) if (lease.sessionId === sessionId) this.retire(lease); }
  dispose(): void { this.stopped = true; for (const lease of this.leases.values()) { this.retire(lease); clearTimeout(lease.timer); } this.leases.clear(); for (const r of this.registrations) r.alive = false; this.registrations.clear(); }
}

/** Exported, opt-in demonstration for a real plugin or an isolated host fixture. No model/send side effect. */
export function registerPluginInteractionDemo(service: MobileInteractionsService, caller: PluginInteractionRegistrationContext, sessionId: string): () => void {
  return service.register(caller, { sessionId, pluginId: "cetus.interaction-demo", title: "交互演示", text: "填写内容并确认后，将结果填入草稿。", actions: [
    { id: "greet", label: "填入草稿", fields: [
      { id: "name", label: "称呼", type: "text", required: true, maxLength: 80 },
      { id: "tone", label: "语气", type: "select", required: true, options: [{ value: "hello", label: "你好" }, { value: "thanks", label: "谢谢" }] },
      { id: "tags", label: "附加选项", type: "multiselect", options: [{ value: "welcome", label: "欢迎" }, { value: "day", label: "祝好" }] },
      { id: "confirm", label: "确认填入当前草稿", type: "confirm", required: true },
    ] }, { id: "ping", label: "显示提示" },
  ], invoke(input) { if (input.actionId === "ping") return [{ type: "toast", text: "插件按钮调用成功" }]; return [{ type: "insert", text: `${input.values.tone === "thanks" ? "谢谢" : "你好"}，${input.values.name}！` }, { type: "toast", text: "已生成草稿，请检查后发送" }]; } });
}
