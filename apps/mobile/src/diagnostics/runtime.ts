import {
  DIAGNOSTIC_EVENT_LIMIT, DIAGNOSTIC_MAX_BYTES, DIAGNOSTIC_SCHEMA_VERSION,
  type DiagnosticBundle, type DiagnosticEvent, type DiagnosticSource, type DiagnosticSourceStatus,
  type DiagnosticsAvailability, type DiagnosticsExportResult, type DiagnosticsPreview,
  type DiagnosticsRuntime, type DiagnosticsRuntimeOptions,
} from "../contracts/diagnostics.ts";
import { integer, own, sanitizeApp, sanitizeConnection, sanitizeControl, sanitizeEvent, sanitizeNotifications, sanitizeSystem, utf8Bytes } from "./sanitize.ts";

const SOURCES = ["runtime", "system", "notifications", "control"] as const;
type ReadResult = { status: DiagnosticSourceStatus; value?: unknown };
const MAX_ELAPSED = 365 * 24 * 60 * 60 * 1000;

/** No logger/store/native objects are retained: only independently projected scalar facts and events. */
export function createDiagnosticsRuntime(options: DiagnosticsRuntimeOptions = {}): DiagnosticsRuntime {
  const now = options.now ?? Date.now;
  const initial = now();
  const started = Number.isFinite(initial) ? initial : 0;
  const timeoutMs = Math.max(1, Math.min(5000, integer(options.sourceTimeoutMs, 5000) ?? 1200));
  const capacity = Math.max(0, Math.min(DIAGNOSTIC_EVENT_LIMIT, integer(options.eventCapacity, DIAGNOSTIC_EVENT_LIMIT) ?? DIAGNOSTIC_EVENT_LIMIT));
  const events: DiagnosticEvent[] = [];
  const approved = new WeakMap<DiagnosticsPreview, string>();
  const pending = new Map<string, Promise<ReadResult>>();
  let droppedEvents = 0, sequence = 0, disposed = false;
  let collecting: Promise<DiagnosticsPreview> | undefined;
  let exporting = false;
  const elapsed = () => {
    const value = now() - started;
    return Number.isFinite(value) ? Math.max(0, Math.min(MAX_ELAPSED, Math.floor(value))) : 0;
  };
  async function read(name: string, reader?: () => unknown | Promise<unknown>): Promise<ReadResult> {
    if (disposed || !reader) return { status: "unavailable" };
    // A timed-out underlying read remains the sole outstanding call for that source.
    // Repeated previews cannot create an unbounded backlog against a hung native module.
    let operation = pending.get(name);
    if (!operation) {
      operation = Promise.resolve().then(reader).then(
        value => ({ status: "available" as const, value }),
        () => ({ status: "error" as const }),
      );
      pending.set(name, operation);
      const current = operation;
      void current.then(() => { if (pending.get(name) === current) pending.delete(name); });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<ReadResult>(resolve => { timer = setTimeout(() => resolve({ status: "timeout" }), timeoutMs); }),
      ]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  async function availability(): Promise<DiagnosticsAvailability> {
    if (disposed || !options.native) return { supported: false, reason: "unavailable" };
    const result = await read("exporter", () => options.native!.prepare());
    if (disposed) return { supported: false, reason: "unavailable" };
    if (result.status !== "available") return { supported: false, reason: result.status === "timeout" ? "timeout" : "error" };
    const supported = own(result.value, "supported") === true && own(result.value, "schemaVersion") === DIAGNOSTIC_SCHEMA_VERSION &&
      (integer(own(result.value, "maxBytes"), 16 * 1024 * 1024) ?? 0) >= DIAGNOSTIC_MAX_BYTES;
    return { supported, reason: supported ? "ready" : "unavailable" };
  }
  const runtime: DiagnosticsRuntime = {
    record(value) {
      if (disposed) return false;
      const event = sanitizeEvent(value, sequence + 1, elapsed());
      if (!event) return false;
      sequence++;
      if (capacity === 0) { droppedEvents++; return true; }
      if (events.length === capacity) { events.shift(); droppedEvents++; }
      events.push(event);
      return true;
    },
    collect() {
      if (collecting) return collecting;
      const run = async (): Promise<DiagnosticsPreview> => {
        const readers: Record<DiagnosticSource, (() => unknown | Promise<unknown>) | undefined> = {
          runtime: options.getFacts, system: options.readSources?.system,
          notifications: options.readSources?.notifications, control: options.readSources?.control,
        };
        const results = await Promise.all(SOURCES.map(async source => [source, await read(source, readers[source])] as const));
        const values = Object.fromEntries(results) as Record<DiagnosticSource, ReadResult>;
        const bundle: DiagnosticBundle = {
          schemaVersion: DIAGNOSTIC_SCHEMA_VERSION, elapsedMs: elapsed(),
          sources: { runtime: "unavailable", system: "unavailable", notifications: "unavailable", control: "unavailable" },
          facts: { app: {}, connection: {}, system: {}, notifications: {}, control: {} },
          events: disposed ? [] : events.map(event => ({ ...event })), droppedEvents,
        };
        for (const source of SOURCES) bundle.sources[source] = disposed ? "unavailable" : values[source].status;
        if (!disposed) {
          const value = values.runtime.value;
          bundle.facts.app = sanitizeApp(own(value, "app"));
          bundle.facts.connection = sanitizeConnection(own(value, "connection"));
          bundle.facts.system = sanitizeSystem(values.system.value);
          bundle.facts.notifications = sanitizeNotifications(values.notifications.value);
          bundle.facts.control = sanitizeControl(values.control.value);
          for (const source of SOURCES) {
            const usable = source === "runtime" ? Object.keys(bundle.facts.app).length + Object.keys(bundle.facts.connection).length : Object.keys(bundle.facts[source]).length;
            if (bundle.sources[source] === "available" && !usable) bundle.sources[source] = "invalid";
          }
        }
        let json = JSON.stringify(bundle, null, 2);
        while (utf8Bytes(json) > DIAGNOSTIC_MAX_BYTES && bundle.events.length) {
          bundle.events.shift(); bundle.droppedEvents++;
          json = JSON.stringify(bundle, null, 2);
        }
        if (utf8Bytes(json) > DIAGNOSTIC_MAX_BYTES) throw new Error("diagnostics limit exceeded");
        const availableSources = Object.values(bundle.sources).filter(status => status === "available").length;
        const preview: DiagnosticsPreview = Object.freeze({ json, summary: Object.freeze({
          bytes: utf8Bytes(json), eventCount: bundle.events.length, droppedEvents: bundle.droppedEvents,
          availableSources, totalSources: SOURCES.length, degradedSources: SOURCES.length - availableSources,
          connection: Object.freeze({ ...bundle.facts.connection }),
          network: Object.freeze({
            ...(bundle.facts.system.networkAvailable === undefined ? {} : { networkAvailable: bundle.facts.system.networkAvailable }),
            ...(bundle.facts.system.networkBlocked === undefined ? {} : { networkBlocked: bundle.facts.system.networkBlocked }),
          }),
        }) });
        if (!disposed) approved.set(preview, json);
        return preview;
      };
      const operation = run();
      collecting = operation;
      void operation.then(() => { if (collecting === operation) collecting = undefined; }, () => { if (collecting === operation) collecting = undefined; });
      return operation;
    },
    availability,
    async export(preview): Promise<DiagnosticsExportResult> {
      if (disposed || !options.native) return { status: "unavailable" };
      const json = approved.get(preview);
      if (!json || exporting) return { status: "error" };
      exporting = true;
      try {
        if (!(await availability()).supported || disposed) return { status: "unavailable" };
        // System picker is explicitly user-paced. No timer fakes its successful completion.
        const value = await options.native.export(json);
        const status = own(value, "status");
        return { status: status === "saved" || status === "cancelled" || status === "unavailable" ? status : "error" };
      } catch { return { status: "error" }; }
      finally { exporting = false; }
    },
    clearEvents() { events.length = 0; droppedEvents = 0; },
    dispose() { disposed = true; events.length = 0; pending.clear(); },
  };
  return runtime;
}
