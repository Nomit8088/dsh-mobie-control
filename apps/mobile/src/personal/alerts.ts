import { DEFAULT_LIMITS, personalHash } from "@dsh-mobile/protocol";

type Mode = "off" | "online" | "background";
type Status = Mode | "denied" | "restricted" | "unavailable";
type Settings = { readonly status: Status | "changing" | "stopping" | "stop-unknown" };
export interface AlertNative {
  configurePersonalAlerts(ref: string, connectionId: string, mode: Mode): Promise<Status>;
  publishPersonalAlert(ref: string, connectionId: string, digest: string, action: "show" | "dismiss" | "clear"): Promise<void>;
}
interface AlertClient {
  readonly native: unknown;
  readonly binding: { kind: "workbench" | "bot"; keyRef: string; targetId: string; bindingId: string; grantRev: number | null };
  readonly connectionId: string;
  check(): void;
}

const id = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 512;

/** Call only after the live subscription and resource permissions have been checked by the view model. */
export function createPersonalAlerts(client: AlertClient) {
  const native = client.native as Partial<AlertNative>;
  const binding = client.binding;
  const ref = binding.keyRef, connection = client.connectionId;
  const { grantRev, bindingId, targetId, kind } = binding;
  const seen = new Set<string>();
  const listeners = new Set<() => void>();
  let settings: Settings = { status: "off" };
  let revision = 0, disposed = false, enabled = false;
  let interrupt: (() => void) | undefined;
  const set = (status: Settings["status"]) => {
    settings = { status };
    if (status !== "changing") enabled = status === "online" || status === "background" || status === "restricted";
    listeners.forEach(fn => fn());
  };
  function current() {
    try {
      client.check();
      return !disposed && Number.isSafeInteger(grantRev) && Number(grantRev) > 0 && client.binding === binding && client.connectionId === connection
        && binding.keyRef === ref && binding.grantRev === grantRev && binding.bindingId === bindingId && binding.targetId === targetId && binding.kind === kind;
    } catch { return false; }
  }

  // Release the JS waiter on cancellation even if the system prompt never calls back.
  async function request(mode: Mode) {
    let cancel!: () => void;
    const cancelled = new Promise<null>(resolve => { cancel = () => resolve(null); });
    interrupt = cancel;
    const timer = mode === "off" ? setTimeout(cancel, DEFAULT_LIMITS.reqTimeoutMs) : undefined;
    try { return await Promise.race([native.configurePersonalAlerts?.(ref, connection, mode), cancelled]); }
    catch { return null; }
    finally {
      clearTimeout(timer);
      if (interrupt === cancel) interrupt = undefined;
    }
  }

  // Invalidate any outstanding permission/service result before asking native to stop.
  async function stop(after: "off" | "denied" | "unavailable") {
    if (settings.status === "stopping" || !current()) return;
    const ticket = ++revision;
    interrupt?.();
    set("stopping");
    if (ticket !== revision || !current()) return;
    const stopped = await request("off") === "off";
    if (ticket === revision && current()) set(stopped ? after : "stop-unknown");
  }

  async function configure(mode: Mode) {
    if (!current()) return;
    if (mode === "off") return stop("off");
    if (settings.status === "changing" || settings.status === "stopping" || settings.status === "stop-unknown") return;
    if (!native.configurePersonalAlerts || !native.publishPersonalAlert) return enabled ? stop("unavailable") : set("unavailable");
    const ticket = ++revision;
    set("changing");
    if (ticket !== revision || !current()) return;
    const result = await request(mode);
    if (ticket !== revision || !current()) return;
    if (result === mode || (result === "restricted" && mode === "background")) return set(result);
    if (result === "denied") return enabled ? stop("denied") : set("denied");
    await stop("unavailable");
  }

  async function publish(action: "show" | "dismiss" | "clear", key = "") {
    const ticket = revision;
    try { await native.publishPersonalAlert!(ref, connection, key, action); }
    catch { if (ticket === revision && current()) await stop("unavailable"); }
  }

  function receive(value: unknown) {
    if (!enabled || !current() || !value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    let resource: unknown[];
    const dismiss = row.t === "interaction/closed";
    if (binding.kind === "bot") {
      if (row.t !== "bot/turn/terminal" || !id(row.threadId) || !id(row.turnId) || !id(row.requestId)) return;
      resource = ["terminal", row.threadId, row.turnId, row.requestId];
    } else {
      if (!id(row.sessionId)) return;
      if (row.t === "approval/request" || row.t === "question/request" || dismiss) {
        if (!id(row.pendingId) || !id(row.interactionKey)) return;
        resource = ["interaction", row.sessionId, row.interactionKey, row.pendingId];
      } else {
        const event = row.event as { type?: string; seq?: number } | undefined;
        if (row.t !== "event" || event?.type !== "turn/end" || !Number.isSafeInteger(row.seq) ||
          event.seq !== row.seq || Number(row.seq) < 0) return;
        resource = ["turn", row.sessionId, row.seq];
      }
    }
    const digest = personalHash(["cetus/personal/v1/alert", binding.kind, binding.targetId, binding.bindingId, binding.grantRev, ...resource]);
    if (!dismiss && seen.has(digest)) return;
    seen.add(digest);
    if (seen.size > 256) seen.delete(seen.values().next().value!);
    void publish(dismiss ? "dismiss" : "show", digest);
  }

  return {
    configure, receive,
    clear() { if (enabled && current()) void publish("clear"); },
    getSnapshot: () => settings.status,
    getSettings: () => settings,
    leaveSettings() {
      if (disposed) return;
      if (settings.status === "changing") void stop("off");
      else set(settings.status); // Retire old buttons, preserving an already confirmed connection preference.
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      interrupt?.();
      listeners.clear();
      seen.clear();
      set("off");
      try { void native.configurePersonalAlerts?.(ref, connection, "off").catch(() => {}); }
      catch { /* Socket retirement also stops this connection's native alerts. */ }
    },
  };
}

export type PersonalAlerts = ReturnType<typeof createPersonalAlerts>;
