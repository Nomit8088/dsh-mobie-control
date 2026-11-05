import type { SpeechBridge, SpeechDraftTarget, SpeechError, SpeechInput, SpeechNativeEvent, SpeechSession, SpeechSessionOptions, SpeechSnapshot } from "../contracts/speech.ts";

const MAX_TEXT = 32768;
let nextRequest = 0;
const errors: readonly SpeechError[] = ["unavailable", "permission_denied", "permission_blocked", "network", "audio", "no_match", "busy", "language_unavailable", "timeout", "failed", "too_long"];
interface Run { id: string; target: SpeechDraftTarget; cancelTimer?: () => void; }
export interface SpeechRuntimeOptions {
  schedule?: (callback: () => void, milliseconds: number) => () => void;
}

/** One session per composer mount. Both native request ids and live draft identity fence results. */
export function createSpeechInput(bridge?: SpeechBridge, runtimeOptions: SpeechRuntimeOptions = {}): SpeechInput {
  const schedule = runtimeOptions.schedule ?? ((callback, delay) => { const timer = setTimeout(callback, delay); return () => clearTimeout(timer); });
  return { createSession(options: SpeechSessionOptions): SpeechSession {
    let snapshot: SpeechSnapshot = Object.freeze({ phase: "idle", availability: bridge ? "unknown" : "unavailable" });
    let foreground = options.foreground ?? true;
    let disposed = false;
    let run: Run | null = null;
    let probe = 0;
    const listeners = new Set<() => void>();
    const publish = (patch: Partial<SpeechSnapshot>) => {
      if (disposed) return;
      snapshot = Object.freeze({ ...snapshot, ...patch });
      for (const listener of [...listeners]) { try { listener(); } catch { /* UI listeners do not own recognition. */ } }
    };
    const cancelNative = (id: string) => { try { void bridge?.cancel(id).catch(() => {}); } catch { /* Best effort native cleanup. */ } };
    const finish = (active: Run, error?: SpeechError) => {
      if (run !== active) return;
      run = null;
      active.cancelTimer?.();
      cancelNative(active.id);
      publish({ phase: "idle", error });
    };
    const current = (active: Run): boolean => {
      if (disposed || run !== active) return false;
      const target = foreground ? options.readDraft() : null;
      if (target === null || target.scope !== active.target.scope || target.revision !== active.target.revision || target.text !== active.target.text) {
        finish(active); return false;
      }
      return true;
    };
    const arm = (active: Run, milliseconds: number) => {
      active.cancelTimer?.();
      active.cancelTimer = schedule(() => { if (current(active)) finish(active, "timeout"); }, milliseconds);
    };
    const onEvent = (event: SpeechNativeEvent) => {
      const active = run;
      if (!active || event.requestId !== active.id || !current(active)) return;
      switch (event.kind) {
        case "listening":
          if (snapshot.phase !== "starting") return;
          arm(active, 60_000); publish({ phase: "listening" }); return;
        case "transcribing":
          arm(active, 15_000); publish({ phase: "transcribing" }); return;
        case "cancelled": finish(active); return;
        case "error": finish(active, errors.includes(event.code as SpeechError) ? event.code : "failed"); return;
        case "result": {
          const recognized = typeof event.text === "string" ? event.text.trim() : "";
          if (!recognized) { finish(active, "no_match"); return; }
          const base = active.target.text;
          const text = base + (base && !/\s$/.test(base) ? " " : "") + recognized;
          if (text.length > MAX_TEXT) { finish(active, "too_long"); return; }
          // Retire first: applying the draft updates store subscribers synchronously.
          finish(active);
          const target = !disposed && foreground ? options.readDraft() : null;
          if (run === null && target?.scope === active.target.scope && target.revision === active.target.revision && target.text === active.target.text) options.applyDraft(text);
        }
      }
    };
    let unsubscribe: (() => void) | undefined;
    try { unsubscribe = bridge?.subscribe(onEvent); }
    catch { publish({ availability: "unavailable", error: "unavailable" }); }
    const availableBridge = bridge !== undefined && unsubscribe !== undefined;
    const session: SpeechSession = {
      getSnapshot: () => snapshot,
      subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => { listeners.delete(listener); }; },
      async refresh() {
        if (disposed || !availableBridge) return;
        const version = ++probe;
        try {
          const result = await bridge!.capabilities();
          if (!disposed && version === probe) publish({ availability: result.available === true ? "available" : "unavailable" });
        } catch { if (!disposed && version === probe) publish({ availability: "unavailable" }); }
      },
      async start() {
        if (disposed || run || !foreground) return;
        const target = options.readDraft();
        if (target === null) return;
        if (!availableBridge) { publish({ availability: "unavailable", error: "unavailable" }); return; }
        const active: Run = { id: `speech-${Date.now()}-${++nextRequest}`, target: { ...target } };
        run = active;
        publish({ phase: "starting", error: undefined });
        arm(active, 120_000);
        try {
          const capability = await bridge!.capabilities();
          if (!current(active)) return;
          publish({ availability: capability.available === true ? "available" : "unavailable" });
          if (capability.available !== true) { finish(active, "unavailable"); return; }
          const permission = await bridge!.requestPermission();
          if (!current(active)) return;
          if (permission !== "granted") { finish(active, permission === "blocked" ? "permission_blocked" : "permission_denied"); return; }
          arm(active, 15_000);
          await bridge!.start(active.id);
          // Native events can complete or cancel a run before this promise settles.
          if (!current(active)) return;
        } catch { if (current(active)) finish(active, "failed"); }
      },
      async stop() {
        const active = run;
        if (!active || !current(active) || snapshot.phase !== "listening") return;
        arm(active, 15_000); publish({ phase: "transcribing" });
        try { await bridge!.stop(active.id); } catch { if (current(active)) finish(active, "failed"); }
      },
      cancel() { if (run) finish(run); },
      sync() { if (run) current(run); },
      setForeground(value) { foreground = value; if (!value && run) finish(run); },
      dispose() {
        if (disposed) return;
        if (run) finish(run);
        disposed = true; probe++;
        unsubscribe?.(); listeners.clear();
      },
    };
    return session;
  } };
}
