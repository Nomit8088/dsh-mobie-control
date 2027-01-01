/**
 * CET-055 Bridge service for read-only model catalog discovery, isolated per-session
 * `agent.model.select` application, expected-event personal cursor verification,
 * durable phased intents, and continuous `request/header` evidence observation.
 *
 * Guarantees:
 * - `catalog()` and `inspect()` NEVER call `controller.resolveAgent()` (never wake cold sessions).
 * - Writes NEVER call `controller.selectModel()` (never mutate `agentDefaultModel`).
 * - Same-value selection performs zero `agent.model.select` writes.
 * - Durable intent reservation precedes every `create`, `select`, and `prompt` call.
 * - Losing a response never triggers a second create or send; partial states stay auditable.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  BOT_DISPATCH_ACTUAL_MAX_INLINE,
  BOT_DISPATCH_CATALOG_MAX_PAGE,
  BridgeError,
  choiceToHostSelection,
  parseDshConfigCatalogArgs,
  parseDshConfigInspectArgs,
  parseDshConfigOpenArgs,
  parseDshConfigSendArgs,
  parseDshDispatchUnwatchArgs,
  parseDshDispatchWatchArgs,
  platformCanonicalJson,
  sameDispatchModelChoice,
  type DispatchActualCall,
  type DispatchCatalog,
  type DispatchDelivery,
  type DispatchModelChoice,
  type DispatchModelOption,
  type DshConfigInspectFile,
  type DshConfigInspectReply,
  type DshConfigOpenReply,
  type DshConfigSendReply,
  type DshDispatchChangedEvent,
  type DshDispatchUnwatchReply,
  type DshDispatchWatchEventKind,
  type DshDispatchWatchReply,
  type PlatformSigned,
} from "@dsh-mobile/protocol";
import type { BotDshRequestScope } from "./bot-dsh-transport.ts";
import { basenameOf } from "./files.ts";
import { dispatchEnvironment } from "./personal-workspace.ts";
import { sha256Hex } from "./platform-http.ts";
import type { SessionControllerLike, SessionService } from "./sessions.ts";
import type { TaskAgentLike, TaskSessionLike, CordisSessionEventLike } from "./task-cordis-host.ts";
import { snapshotTaskSession, traceTaskInput } from "./task-host-trace.ts";
import type { WorkspaceService } from "./workspaces.ts";

type Row = Record<string, unknown>;
const asRow = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? v as Row : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const idToken = (v: unknown, max = 256): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9._:@+-]+$/u.test(v);
const modelIdToken = (v: unknown, max = 256): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9._:@+/-]+$/u.test(v) && !v.includes("..");
const CATALOG_FRESHNESS_TTL_MS = 10 * 60_000;
const display = (v: unknown, max: number, fallback: string): string =>
  (nonEmpty(v) ? v : fallback).replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").trim().slice(0, max) || fallback.slice(0, max);

interface ModelControllerLike { catalog?(): Promise<unknown> }
interface LlmLike {
  isModelInCatalog?(provider: string, model: string): boolean | Promise<boolean>;
  resolveCallConfig?(config: { provider: string; model: string; reasoningEffort?: string }, signal?: AbortSignal): Promise<unknown>;
}
interface AgentWithModel extends TaskAgentLike {
  model?: {
    current(): Readonly<{ provider: string; model: string; reasoningEffort?: string }> | undefined;
    select(selection: Readonly<{ provider: string; model: string; reasoningEffort?: string }>): void;
  };
  options?: unknown;
  session: TaskSessionLike & {
    header?: { cwd?: string };
    append?(type: string, data: unknown): { seq: number };
  };
}

export interface DispatchConfigDeps {
  ctx: { get(name: string): unknown };
  sessions: SessionService;
  controller: SessionControllerLike;
  workspaces: WorkspaceService;
  agent(id: string): TaskAgentLike | undefined;
  pending(id: string): boolean;
  jobs?(id?: string): readonly Record<string, unknown>[] | undefined;
  flush?(session: TaskSessionLike): Promise<boolean | void> | undefined;
  approval?(session: TaskSessionLike): boolean;
  readPersonalCursor?(scope: BotDshRequestScope, sessionId: string): Promise<string | undefined>;
  authorize(): void;
  now?: () => number;
  /** Internal test hook for crash injection between durable phase writes. */
  onPhaseWrite?: (phase: string, dispatchId: string) => void;
}

interface IntentRow {
  owner: string;
  dispatch_id: string;
  phase: "open" | "send";
  attempt_id: string;
  send_request_id: string;
  digest: string;
  rpc_id: string;
  workspace_id: string;
  environment_identity: string | null;
  session_id: string | null;
  bound_config_revision: string | null;
  first_seq: number;
  state: string;
  applied_json: string | null;
  requested_json: string;
  revision: number;
  text_digest: string | null;
  updated_at: number;
}

interface FullCatalogSnapshot {
  catalogRevision: string;
  defaultSelection: { provider: string; model: string; reasoningEffort?: string } | null;
  models: DispatchModelOption[];
  byKey: Map<string, DispatchModelOption>;
  partial: boolean;
}

const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);

function sameHostSelection(
  a: { provider: string; model: string; reasoningEffort?: string } | undefined,
  b: { provider: string; model: string; reasoningEffort?: string } | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort;
}

function parseRawSelection(raw: unknown): { provider: string; model: string; reasoningEffort?: string } | undefined {
  const r = asRow(raw);
  if (!modelIdToken(r.provider) || !modelIdToken(r.model)) return undefined;
  const effort = r.reasoningEffort;
  if (effort !== undefined && !idToken(effort)) return undefined;
  return { provider: r.provider, model: r.model, ...(effort !== undefined ? { reasoningEffort: effort } : {}) };
}

function toModelChoice(
  sel: { provider: string; model: string; reasoningEffort?: string } | undefined,
  byKey: Map<string, DispatchModelOption>,
): DispatchModelChoice | undefined {
  if (!sel) return undefined;
  const opt = byKey.get(modelKey(sel.provider, sel.model));
  if (!opt) return undefined;
  if (sel.reasoningEffort !== undefined) {
    if (opt.effortSupport !== "selectable" || !opt.efforts.includes(sel.reasoningEffort)) return undefined;
    return { provider: sel.provider, model: sel.model, effortMode: "explicit", reasoningEffort: sel.reasoningEffort };
  }
  if (opt.effortSupport === "unsupported") {
    return { provider: sel.provider, model: sel.model, effortMode: "unsupported" };
  }
  if (opt.effortSupport === "selectable" && opt.defaultEffort !== undefined) {
    return { provider: sel.provider, model: sel.model, effortMode: "default", effectiveDefault: opt.defaultEffort };
  }
  return undefined;
}

function selectionConfigRevision(
  target: { hostId: string; workspaceId: string; mode: "create" | "continue"; sessionId?: string },
  sel: { provider: string; model: string; reasoningEffort?: string } | undefined,
  marker: string | number,
  environmentIdentity: string,
): string {
  return sha256Hex(platformCanonicalJson([
    "cetus/config-rev/v1",
    target.hostId,
    target.workspaceId,
    environmentIdentity,
    target.mode,
    target.sessionId ?? null,
    sel ? [sel.provider, sel.model, sel.reasoningEffort ?? null] : null,
    String(marker),
  ]));
}

function eventSelectionMarker(
  events: readonly CordisSessionEventLike[],
  currentSel?: { provider: string; model: string; reasoningEffort?: string },
): string {
  let count = 0;
  let lastSeq = -1;
  let effective: { provider: string; model: string; reasoningEffort?: string } | null | undefined = undefined;
  for (const e of events) {
    if (e.type === "model/selection") {
      count++;
      lastSeq = e.seq;
      effective = parseRawSelection(e.data) ?? null;
    } else if (e.type === "request/header") {
      const hdrSel = parseRawSelection(asRow(e.data?.header).config);
      if (!hdrSel) {
        count++;
        lastSeq = e.seq;
        effective = null;
      } else if (effective === undefined) {
        if (!sameHostSelection(hdrSel, currentSel)) {
          count++;
          lastSeq = e.seq;
        }
        effective = hdrSel;
      } else if (!effective || !sameHostSelection(hdrSel, effective)) {
        count++;
        lastSeq = e.seq;
        effective = hdrSel;
      }
    }
  }
  return `ev:${count}:${lastSeq}`;
}

export function configOwnerKey(scope: BotDshRequestScope, lease: PlatformSigned<"bot-dsh-config-lease">): string {
  return dispatchOwnerDigest(
    scope.accountId,
    scope.nodeId,
    lease.payload.botId,
    scope.hostId ?? lease.payload.hostId,
    lease.payload.route,
    scope.grantEpoch ?? lease.payload.botHostGrantEpoch,
  );
}

export function dispatchOwnerDigest(accountId: string, nodeId: string, botId: string, hostId: string,
  route: "ordinary" | "personal", grantEpoch: number): string {
  return sha256Hex(platformCanonicalJson([accountId, nodeId, botId, hostId, route, grantEpoch]));
}

export function personalConfigOwnerKey(
  accountId: string,
  nodeId: string,
  botId: string,
  hostId: string,
  grantEpoch: number,
): string {
  return dispatchOwnerDigest(accountId, nodeId, botId, hostId, "personal", grantEpoch);
}

export function configRpcId(owner: string, route: "ordinary" | "personal", sendRequestId: string): string {
  const hash = sha256Hex(platformCanonicalJson([owner, route, sendRequestId]));
  return route === "personal" ? `personal_${hash}` : `bot_dsh_${hash}`;
}

export function configRunId(rpcId: string, messageId: string, insertSeq: number): string {
  return sha256Hex(platformCanonicalJson([rpcId, messageId, insertSeq]));
}

function verifyChoiceMatchesHeader(
  requested: DispatchModelChoice,
  header: Row,
): "matched" | "mismatch" | "unknown" {
  const cfg = asRow(header.config);
  const defaults = asRow(header.adapterDefaults);
  if (!modelIdToken(cfg.provider) || !modelIdToken(cfg.model)) return "unknown";
  if (cfg.provider !== requested.provider || cfg.model !== requested.model) return "mismatch";
  const actualEffort = cfg.reasoningEffort === undefined ? undefined : idToken(cfg.reasoningEffort) ? cfg.reasoningEffort : null;
  if (actualEffort === null) return "unknown";
  const adapterDefaulted = defaults.reasoningEffort === true;
  if (requested.effortMode === "explicit") {
    if (adapterDefaulted) return "mismatch";
    return actualEffort === requested.reasoningEffort ? "matched" : "mismatch";
  }
  if (requested.effortMode === "unsupported") {
    return actualEffort === undefined ? "matched" : "mismatch";
  }
  // effortMode === "default"
  if (!adapterDefaulted && actualEffort !== undefined) {
    // Host materialized without adapterDefaults flag — cannot prove it followed default.
    return actualEffort === requested.effectiveDefault ? "unknown" : "mismatch";
  }
  if (actualEffort === undefined) return "unknown";
  return actualEffort === requested.effectiveDefault ? "matched" : "mismatch";
}

function headerToChoice(header: Row, requestedFallback: DispatchModelChoice): DispatchModelChoice | null {
  const cfg = asRow(header.config);
  const defaults = asRow(header.adapterDefaults);
  if (!modelIdToken(cfg.provider) || !modelIdToken(cfg.model)) return null;
  if (cfg.reasoningEffort === undefined) {
    return { provider: cfg.provider, model: cfg.model, effortMode: "unsupported" };
  }
  if (!idToken(cfg.reasoningEffort)) return null;
  if (defaults.reasoningEffort === true) {
    return { provider: cfg.provider, model: cfg.model, effortMode: "default", effectiveDefault: cfg.reasoningEffort };
  }
  // Preserve unsupported/default ambiguity strictly — explicit header effort is reported as explicit.
  void requestedFallback;
  return { provider: cfg.provider, model: cfg.model, effortMode: "explicit", reasoningEffort: cfg.reasoningEffort };
}

function scanPresentedFiles(events: readonly CordisSessionEventLike[], targetTurn: number): DshConfigInspectFile[] {
  const out: DshConfigInspectFile[] = [];
  for (const event of events) {
    if (event.type !== "deliverables/presented") continue;
    const data = asRow(event.data);
    if (data.turn !== targetTurn || !Array.isArray(data.files)) continue;
    data.files.forEach((rawFile, index) => {
      const f = asRow(rawFile);
      if (nonEmpty(f.path)) {
        out.push({ seq: event.seq, index, name: display(basenameOf(f.path), 256, "file") });
      }
    });
  }
  return out.slice(0, 32);
}

/**
 * Inspect continuous session events for actual `request/header` → `assistant/attempt` / `assistant/message`
 * evidence tied strictly to `rpcId`. Never infers match from a lone header or broken history.
 */
export function collectActualCallsEvidence(
  events: readonly CordisSessionEventLike[],
  rpcId: string,
  textDigest: string,
  inherited: number,
  firstSeq: number,
  requested: DispatchModelChoice,
  route: "ordinary" | "personal",
): {
  trace: ReturnType<typeof traceTaskInput>;
  actual: DispatchActualCall[];
  verification: "pending" | "matched" | "mismatch" | "unknown";
  runId?: string;
  executionEnded: boolean;
  turnOutcome?: "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
  files: DshConfigInspectFile[];
  reasonCode?: string;
} {
  const trace = route === "personal"
    ? traceTaskInput(events, rpcId, textDigest, inherited, [], "personal")
    : traceTaskInput(events, rpcId, textDigest, inherited);
  if (trace.status === "missing") {
    return { trace, actual: [], verification: "pending", executionEnded: false, files: [] };
  }
  if (trace.status === "corrupted") {
    return { trace, actual: [], verification: "unknown", executionEnded: false, files: [], reasonCode: "history_corrupted" };
  }
  if (trace.status === "claimed") {
    return { trace, actual: [], verification: "pending", executionEnded: false, files: [] };
  }
  if (trace.insertSeq === undefined || trace.insertSeq < firstSeq) {
    return { trace, actual: [], verification: "unknown", executionEnded: false, files: [], reasonCode: "seq_mismatch" };
  }
  const runId = trace.messageId ? configRunId(rpcId, trace.messageId, trace.insertSeq) : undefined;
  const executionEnded = trace.status === "completed" || trace.status === "failed" || trace.status === "cancelled";
  const turnOutcome: "completed" | "failed" | "cancelled" | "interrupted" | "unknown" | undefined =
    trace.status === "completed" ? "completed"
    : trace.status === "failed" ? "failed"
    : trace.status === "cancelled" ? "cancelled"
    : executionEnded ? "unknown"
    : undefined;
  if (trace.status === "queued" || trace.turnId === undefined) {
    return { trace, actual: [], verification: "pending", runId, executionEnded: false, files: [] };
  }
  const targetTurn = Number(trace.turnId);
  if (!Number.isSafeInteger(targetTurn) || targetTurn <= 0) {
    return { trace, actual: [], verification: "unknown", runId, executionEnded, ...(turnOutcome ? { turnOutcome } : {}), files: [], reasonCode: "turn_invalid" };
  }

  let activeHeader: { seq: number; data: Row } | undefined;
  let sawGap = false;
  let sawHeaderInTurn = false;
  let currentStep = 0;
  let stepAttempts = 0;
  const actual: DispatchActualCall[] = [];
  const verdicts: Array<"matched" | "mismatch" | "unknown"> = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || ev.seq !== i) {
      sawGap = true;
      break;
    }
    if (ev.type === "session/migration" || (ev.type === "session/end-seed" && ev.data?.inherited === true && i > inherited)) {
      sawGap = true;
      break;
    }
    if (ev.type === "request/header") {
      const header = asRow(ev.data?.header);
      activeHeader = { seq: ev.seq, data: header };
      if (ev.seq >= trace.insertSeq) sawHeaderInTurn = true;
    } else if (ev.type === "step/start") {
      const d = asRow(ev.data);
      if (d.turn === targetTurn && typeof d.step === "number" && Number.isSafeInteger(d.step) && d.step > 0) {
        currentStep = d.step;
        stepAttempts = 0;
      }
    } else if (ev.type === "assistant/attempt" || ev.type === "assistant/message") {
      const d = asRow(ev.data);
      if (d.turn !== targetTurn) continue;
      const step = typeof d.step === "number" && Number.isSafeInteger(d.step) && d.step > 0 ? d.step : currentStep;
      if (!step) {
        verdicts.push("unknown");
        continue;
      }
      stepAttempts++;
      if (!activeHeader) {
        verdicts.push("unknown");
        continue;
      }
      const parsed = headerToChoice(activeHeader.data, requested);
      if (!parsed) {
        verdicts.push("unknown");
        continue;
      }
      actual.push({
        step,
        attempt: stepAttempts,
        headerSeq: activeHeader.seq,
        eventSeq: ev.seq,
        eventKind: ev.type,
        choice: parsed,
      });
      verdicts.push(verifyChoiceMatchesHeader(requested, activeHeader.data));
    }
  }

  const files = scanPresentedFiles(events, targetTurn);
  const outcomeField = turnOutcome ? { turnOutcome } : {};
  if (sawGap) {
    return { trace, actual, verification: "unknown", runId, executionEnded, ...outcomeField, files, reasonCode: "history_gap" };
  }
  if (!actual.length) {
    // A lone request/header without assistant/attempt or assistant/message NEVER proves actual usage.
    return {
      trace,
      actual: [],
      verification: executionEnded || sawHeaderInTurn ? "unknown" : "pending",
      runId,
      executionEnded,
      ...outcomeField,
      files,
      ...(sawHeaderInTurn ? { reasonCode: "header_without_attempt" } : {}),
    };
  }
  if (verdicts.includes("mismatch")) {
    return { trace, actual, verification: "mismatch", runId, executionEnded, ...outcomeField, files, reasonCode: "config_mismatch" };
  }
  if (verdicts.includes("unknown")) {
    return { trace, actual, verification: "unknown", runId, executionEnded, ...outcomeField, files, reasonCode: "evidence_incomplete" };
  }
  return { trace, actual, verification: "matched", runId, executionEnded, ...outcomeField, files };
}

export class DispatchConfigService {
  private readonly db: DatabaseSync;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly nowFn: () => number;

  constructor(dataDir: string, now?: () => number) {
    this.nowFn = now ?? Date.now;
    this.db = new DatabaseSync(join(dataDir, "dispatch-config.sqlite"), { timeout: 500 });
    this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS dispatch_config_intents (
        owner TEXT NOT NULL,
        dispatch_id TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('open', 'send')),
        attempt_id TEXT NOT NULL,
        send_request_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        rpc_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        environment_identity TEXT,
        session_id TEXT,
        bound_config_revision TEXT,
        first_seq INTEGER NOT NULL,
        state TEXT NOT NULL,
        applied_json TEXT,
        requested_json TEXT NOT NULL,
        text_digest TEXT,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner, dispatch_id, phase)
      ) STRICT;`);
    const cols = new Set(this.db.prepare("PRAGMA table_info(dispatch_config_intents)").all().map(r => r.name));
    if (!cols.has("text_digest")) {
      this.db.exec("ALTER TABLE dispatch_config_intents ADD COLUMN text_digest TEXT");
    }
    if (!cols.has("environment_identity")) {
      this.db.exec("ALTER TABLE dispatch_config_intents ADD COLUMN environment_identity TEXT");
    }
  }

  close(): void {
    this.db.close();
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  private getIntent(owner: string, dispatchId: string, phase: "open" | "send"): IntentRow | undefined {
    return this.db.prepare("SELECT * FROM dispatch_config_intents WHERE owner=? AND dispatch_id=? AND phase=?")
      .get(owner, dispatchId, phase) as unknown as IntentRow | undefined;
  }

  private getAnyIntent(owner: string, dispatchId: string, attemptId: string, sendRequestId: string): IntentRow | undefined {
    return this.db.prepare(`SELECT * FROM dispatch_config_intents
      WHERE owner=? AND dispatch_id=? AND attempt_id=? AND send_request_id=?
      ORDER BY CASE phase WHEN 'send' THEN 0 ELSE 1 END LIMIT 1`)
      .get(owner, dispatchId, attemptId, sendRequestId) as unknown as IntentRow | undefined;
  }

  /**
   * Read-only lookup used by PersonalHost.observe() to correlate a CET-055 personal
   * dispatch's `sendRequestId` with the exact `rpc_id` and `text_digest` written to `dispatch_config_intents`.
   */
  lookupPersonalIntent(owner: string, sessionId: string, sendRequestId: string, environmentIdentity: string): { rpcId: string; digest: string } | undefined {
    const row = this.db.prepare(`SELECT rpc_id, text_digest FROM dispatch_config_intents
      WHERE owner=? AND phase='send' AND session_id=? AND send_request_id=? AND environment_identity=?
        AND state IN ('sending', 'accepted', 'unknown') AND text_digest IS NOT NULL
      LIMIT 1`).get(owner, sessionId, sendRequestId, environmentIdentity) as { rpc_id?: unknown; text_digest?: unknown } | undefined;
    if (!row || typeof row.rpc_id !== "string" || typeof row.text_digest !== "string") return undefined;
    return { rpcId: row.rpc_id, digest: row.text_digest };
  }

  /** Verify that an authenticated config scope owns the exact dispatch/session requested for watch. */
  verifyWatchTarget(
    owner: string,
    dispatchId: string,
    attemptId: string,
    sendRequestId: string,
    sessionId: string,
    deps: DispatchConfigDeps,
  ): boolean {
    const row = this.getAnyIntent(owner, dispatchId, attemptId, sendRequestId);
    const agent = deps.agent(sessionId);
    return Boolean(row?.session_id === sessionId && row.environment_identity && agent &&
      !deps.workspaces.archivedSessionIds().includes(sessionId) &&
      deps.workspaces.localSessionEnvironment(sessionId, agent.session)?.identity === row.environment_identity);
  }

  private optionalService<T>(deps: DispatchConfigDeps, name: string): T | undefined {
    try { return deps.ctx.get(name) as T | undefined; } catch { return undefined; }
  }

  private workspaceIdentity(deps: DispatchConfigDeps, workspaceId: string, expected?: string | null): string {
    deps.authorize();
    const current = deps.workspaces.localWorkspaceEnvironment(workspaceId);
    if (!current || (expected !== undefined && current.identity !== expected)) throw new BridgeError("dsh/target-changed");
    return current.identity;
  }

  private async verifySession(deps: DispatchConfigDeps, workspaceId: string, sessionId: string, identity: string | null) {
    this.workspaceIdentity(deps, workspaceId, identity);
    if (deps.workspaces.workspaceIdFor(sessionId) !== workspaceId || deps.workspaces.archivedSessionIds().includes(sessionId)) {
      throw new BridgeError("session/not-found");
    }
    const target = await dispatchEnvironment(deps.workspaces, sessionId, deps.agent(sessionId)?.session);
    this.workspaceIdentity(deps, workspaceId, identity);
    if (target?.identity !== identity || target.workspaceId !== workspaceId || deps.workspaces.archivedSessionIds().includes(sessionId)) {
      throw new BridgeError("dsh/target-changed");
    }
  }

  private async loadFullCatalog(deps: DispatchConfigDeps): Promise<FullCatalogSnapshot> {
    const modelController = this.optionalService<ModelControllerLike>(deps, "modelController");
    let raw: unknown;
    let partial = false;
    try {
      raw = await modelController?.catalog?.();
    } catch { /* Treat an unavailable catalog as partial, without exposing provider errors. */ }
    const obj = asRow(raw);
    if (!Array.isArray(obj.groups)) {
      return { catalogRevision: sha256Hex("empty-failed"), defaultSelection: null, models: [], byKey: new Map(), partial: true };
    }
    const failures = asArr(obj.failures);
    if (failures.length > 0) partial = true;
    const defaultSelection = parseRawSelection(obj.default) ?? null;

    const models: DispatchModelOption[] = [];
    const byKey = new Map<string, DispatchModelOption>();
    for (const rawGroup of asArr(obj.groups)) {
      const group = asRow(rawGroup);
      if (!modelIdToken(group.id)) {
        partial = true;
        continue;
      }
      const providerId = group.id;
      for (const rawModel of asArr(group.models)) {
        const m = asRow(rawModel);
        if (!modelIdToken(m.id)) {
          partial = true;
          continue;
        }
        const key = modelKey(providerId, m.id);
        if (byKey.has(key)) continue;
        let effortSupport: DispatchModelOption["effortSupport"] = "unsupported";
        let efforts: string[] = [];
        let defaultEffort: string | undefined;
        if (Object.hasOwn(m, "reasoning") && m.reasoning !== undefined) {
          const r = asRow(m.reasoning);
          const rawEfforts = asArr(r.efforts);
          const parsedEfforts: string[] = [];
          let bad = false;
          for (const ef of rawEfforts) {
            const efId = typeof ef === "string" ? ef : asRow(ef).id;
            if (!idToken(efId)) { bad = true; break; }
            if (!parsedEfforts.includes(efId)) parsedEfforts.push(efId);
          }
          if (bad || parsedEfforts.length === 0) {
            effortSupport = "unknown";
            efforts = [];
            partial = true;
          } else {
            effortSupport = "selectable";
            efforts = parsedEfforts;
            if (r.defaultEffort !== undefined) {
              if (idToken(r.defaultEffort) && efforts.includes(r.defaultEffort)) defaultEffort = r.defaultEffort;
              else {
                effortSupport = "unknown";
                efforts = [];
                partial = true;
              }
            }
          }
        }
        const option: DispatchModelOption = {
          provider: providerId,
          model: m.id,
          name: display(m.name, 128, m.id),
          efforts,
          ...(defaultEffort !== undefined ? { defaultEffort } : {}),
          effortSupport,
        };
        models.push(option);
        byKey.set(key, option);
      }
    }
    models.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
    const catalogRevision = sha256Hex(platformCanonicalJson([
      "cetus/catalog-rev/v1",
      defaultSelection ? [defaultSelection.provider, defaultSelection.model, defaultSelection.reasoningEffort ?? null] : null,
      partial,
      models.map(m => [m.provider, m.model, m.effortSupport, m.efforts, m.defaultEffort ?? null]),
      failures.map(f => modelIdToken(asRow(f).id) ? asRow(f).id : "unknown").sort(),
    ]));
    return { catalogRevision, defaultSelection, models, byKey, partial };
  }

  private async readColdOrLiveSelection(
    deps: DispatchConfigDeps,
    sessionId: string,
  ): Promise<{ selection: { provider: string; model: string; reasoningEffort?: string } | undefined; marker: string; busy: boolean; blank?: boolean }> {
    const live = deps.agent(sessionId) as AgentWithModel | undefined;
    let busy = deps.pending(sessionId);
    if (live) {
      if (live.status === "running" || live.inbox.nextStep.length > 0 || live.inbox.nextTurn.length > 0) busy = true;
      const events = snapshotTaskSession(live.session, sessionId);
      const sel = parseRawSelection(live.model?.current?.() ?? live.options);
      const marker = events ? eventSelectionMarker(events, sel) : `live:${live.session.seq}`;
      let blank: boolean | undefined;
      if (typeof deps.controller.projections === "function") {
        const proj = asRow(await deps.controller.projections({ sessionId }, AbortSignal.timeout(5_000)));
        if (proj.kind === "sequenced") {
          const meta = asRow(asRow(proj.values).sessionListMetadata);
          if (typeof meta.blank === "boolean") blank = meta.blank;
        }
      }
      return { selection: sel, marker, busy, blank };
    }
    // Cold session: NEVER call resolveAgent! Read non-activating projections only.
    if (typeof deps.controller.projections !== "function") {
      return { selection: undefined, marker: "unavailable", busy };
    }
    const proj = asRow(await deps.controller.projections({ sessionId }, AbortSignal.timeout(5_000)));
    if (proj.kind !== "sequenced") {
      // migration-required cache hints are NOT exact!
      return { selection: undefined, marker: "migration-required", busy };
    }
    const values = asRow(proj.values);
    const ms = asRow(values.modelSelection);
    const sel = parseRawSelection(ms.next ?? ms.lastUsed);
    const meta = asRow(values.sessionListMetadata);
    const blank = typeof meta.blank === "boolean" ? meta.blank : undefined;
    const asOfSeq = proj.asOfSeq;
    if (typeof asOfSeq !== "number" || !Number.isSafeInteger(asOfSeq) || asOfSeq < -1) {
      return { selection: undefined, marker: "unavailable", busy };
    }
    return { selection: sel, marker: `cold:${asOfSeq}`, busy, blank };
  }

  private assertConfigLease(scope: BotDshRequestScope, method: string, route?: "ordinary" | "personal") {
    scope.authorize();
    const lease = scope.configLease;
    if (!scope.configScope || !lease) throw new BridgeError("capability/unavailable");
    if (!lease.payload.allowedMethods.includes(method as never)) throw new BridgeError("permission/denied");
    if (route && lease.payload.route !== route) throw new BridgeError("permission/denied");
    return lease;
  }

  async catalog(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DispatchCatalog> {
    const args = parseDshConfigCatalogArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    const lease = this.assertConfigLease(scope, "dispatch/catalog", args.target.route);
    if (args.target.hostId !== lease.payload.hostId) throw new BridgeError("permission/denied");
    const identity = this.workspaceIdentity(deps, args.target.workspaceId);
    if (args.target.mode === "continue") await this.verifySession(deps, args.target.workspaceId, args.target.sessionId, identity);

    let selected: DispatchModelChoice | undefined;
    let configRevision: string;
    let origin: "host_default" | "session";
    let busy = false;

    const snap = await this.loadFullCatalog(deps);
    scope.authorize();
    this.workspaceIdentity(deps, args.target.workspaceId, identity);

    if (args.target.mode === "create") {
      origin = "host_default";
      selected = toModelChoice(snap.defaultSelection ?? undefined, snap.byKey);
      configRevision = selectionConfigRevision(args.target, snap.defaultSelection ?? undefined, `default:${snap.catalogRevision}`, identity);
    } else {
      origin = "session";
      const state = await this.readColdOrLiveSelection(deps, args.target.sessionId);
      await this.verifySession(deps, args.target.workspaceId, args.target.sessionId, identity);
      scope.authorize();
      busy = state.busy;
      selected = toModelChoice(state.selection, snap.byKey);
      configRevision = selectionConfigRevision(args.target, state.selection, state.marker, identity);
    }

    const limit = args.limit ?? BOT_DISPATCH_CATALOG_MAX_PAGE;
    const start = args.cursor ? Number.parseInt(args.cursor.replace(/^p_/u, ""), 10) : 0;
    if (!Number.isSafeInteger(start) || start < 0 || (args.cursor && !/^p_\d+$/u.test(args.cursor))) {
      throw new BridgeError("protocol/args-invalid");
    }
    const page = snap.models.slice(start, start + limit);
    const nextCursor = start + page.length < snap.models.length ? `p_${start + page.length}` : undefined;
    const now = deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn();
    return {
      catalogRevision: snap.catalogRevision,
      configRevision,
      models: page,
      ...(selected ? { selected } : {}),
      origin,
      partial: snap.partial,
      busy,
      expiresAt: now + CATALOG_FRESHNESS_TTL_MS,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  private async validateChoiceOnHost(
    deps: DispatchConfigDeps,
    choice: DispatchModelChoice,
    snap: FullCatalogSnapshot,
  ): Promise<{ provider: string; model: string; reasoningEffort?: string }> {
    const opt = snap.byKey.get(modelKey(choice.provider, choice.model));
    if (!opt || opt.effortSupport === "unknown") throw new BridgeError("dispatch/config-mismatch");
    const llm = this.optionalService<LlmLike>(deps, "llm");
    if (typeof llm?.isModelInCatalog === "function") {
      const ok = await llm.isModelInCatalog(choice.provider, choice.model);
      if (!ok) throw new BridgeError("session/model-unavailable");
    }
    const hostSelection = choiceToHostSelection(choice);
    if (choice.effortMode === "explicit") {
      if (opt.effortSupport !== "selectable" || !opt.efforts.includes(choice.reasoningEffort)) {
        throw new BridgeError("session/model-unavailable");
      }
    } else if (choice.effortMode === "unsupported") {
      if (opt.effortSupport !== "unsupported") throw new BridgeError("dispatch/config-mismatch");
    } else {
      if (opt.effortSupport !== "selectable" || opt.defaultEffort !== choice.effectiveDefault) {
        throw new BridgeError("dsh/target-changed");
      }
    }
    if (typeof llm?.resolveCallConfig === "function") {
      const resolved = parseRawSelection(await llm.resolveCallConfig(hostSelection, AbortSignal.timeout(5_000)));
      if (!resolved || resolved.provider !== choice.provider || resolved.model !== choice.model) {
        throw new BridgeError("dispatch/config-mismatch");
      }
      if (choice.effortMode === "explicit" && resolved.reasoningEffort !== choice.reasoningEffort) {
        throw new BridgeError("dispatch/config-mismatch");
      }
      if (choice.effortMode === "default" && resolved.reasoningEffort !== choice.effectiveDefault) {
        throw new BridgeError("dsh/target-changed");
      }
      if (choice.effortMode === "unsupported" && resolved.reasoningEffort !== undefined) {
        throw new BridgeError("dispatch/config-mismatch");
      }
    }
    return hostSelection;
  }

  async open(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigOpenReply> {
    const args = parseDshConfigOpenArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    const { bound } = args;
    const lease = this.assertConfigLease(scope, "dispatch/open", bound.target.route);
    if (bound.target.hostId !== lease.payload.hostId) throw new BridgeError("permission/denied");
    const owner = configOwnerKey(scope, lease);
    const lockKey = `ws:${bound.target.hostId}:${bound.target.workspaceId}`;

    return this.withLock(lockKey, async () => {
      const digest = sha256Hex(platformCanonicalJson(bound));
      const existing = this.getIntent(owner, bound.dispatchId, "open");
      if (existing) {
        if (existing.digest !== digest) throw new BridgeError("dispatch/config-mismatch");
        if (!existing.session_id || !existing.bound_config_revision) throw new BridgeError("operation/unknown");
        await this.verifySession(deps, existing.workspace_id, existing.session_id, existing.environment_identity);
        return {
          dispatchId: existing.dispatch_id,
          sessionId: existing.session_id,
          workspaceId: existing.workspace_id,
          revision: existing.revision,
          boundConfigRevision: existing.bound_config_revision,
        };
      }
      const now = deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn();
      if (bound.executeBy <= now) throw new BridgeError("permission/denied");
      const identity = this.workspaceIdentity(deps, bound.target.workspaceId);
      const current = () => {
        scope.authorize();
        this.workspaceIdentity(deps, bound.target.workspaceId, identity);
      };

      const snap = await this.loadFullCatalog(deps);
      current();
      const expectedDefaultRev = selectionConfigRevision(bound.target, snap.defaultSelection ?? undefined, `default:${snap.catalogRevision}`, identity);
      if (bound.catalogRevision !== snap.catalogRevision || bound.configRevision !== expectedDefaultRev) throw new BridgeError("dsh/target-changed");
      await this.validateChoiceOnHost(deps, bound.choice, snap);
      current();

      const rpcId = configRpcId(owner, bound.target.route, bound.sendRequestId);
      this.db.prepare(`INSERT INTO dispatch_config_intents(
        owner, dispatch_id, phase, attempt_id, send_request_id, digest, rpc_id, workspace_id, environment_identity,
        session_id, bound_config_revision, first_seq, state, applied_json, requested_json, text_digest, revision, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL,-1,'creating',NULL,?,?,1,?)`)
        .run(owner, bound.dispatchId, "open", bound.attemptId, bound.sendRequestId, digest, rpcId,
          bound.target.workspaceId, identity, platformCanonicalJson(bound.choice), bound.instructionDigest, now);
      deps.onPhaseWrite?.("open_reserved", bound.dispatchId);

      current();
      if (bound.executeBy <= (deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn())) throw new BridgeError("permission/denied");
      const created = await deps.sessions.create({ workspaceId: bound.target.workspaceId }, true, current);
      current();
      const wsId = deps.workspaces.workspaceIdFor(created.sessionId);
      if (wsId !== bound.target.workspaceId) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='unknown', session_id=?, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='open'")
          .run(created.sessionId, deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
        throw new BridgeError("operation/unknown", undefined, { sessionId: created.sessionId });
      }
      await this.verifySession(deps, bound.target.workspaceId, created.sessionId, identity);
      const initialState = await this.readColdOrLiveSelection(deps, created.sessionId);
      await this.verifySession(deps, bound.target.workspaceId, created.sessionId, identity);
      const boundConfigRevision = selectionConfigRevision(
        { hostId: bound.target.hostId, workspaceId: bound.target.workspaceId, mode: "continue", sessionId: created.sessionId },
        initialState.selection,
        initialState.marker,
        identity,
      );
      const defaultDrifted = !sameHostSelection(initialState.selection, snap.defaultSelection ?? undefined);
      const nonBlank = initialState.blank === false;
      const doneAt = deps.now?.() ?? this.nowFn();
      this.db.prepare(`UPDATE dispatch_config_intents SET session_id=?, bound_config_revision=?, state='created', revision=2, updated_at=?
        WHERE owner=? AND dispatch_id=? AND phase='open'`)
        .run(created.sessionId, boundConfigRevision, doneAt, owner, bound.dispatchId);
      deps.onPhaseWrite?.("open_created", bound.dispatchId);
      current();
      return {
        dispatchId: bound.dispatchId,
        sessionId: created.sessionId,
        workspaceId: bound.target.workspaceId,
        revision: 2,
        boundConfigRevision,
        ...(defaultDrifted ? { defaultDrifted: true as const } : {}),
        ...(nonBlank ? { nonBlank: true as const } : {}),
      };
    });
  }

  async send(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigSendReply> {
    const args = parseDshConfigSendArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    const { bound, sessionId, text, cursor, boundConfigRevision } = args;
    const lease = this.assertConfigLease(scope, "dispatch/send", bound.target.route);
    if (bound.target.hostId !== lease.payload.hostId) throw new BridgeError("permission/denied");
    if (sha256Hex(text) !== bound.instructionDigest) throw new BridgeError("dispatch/config-mismatch");
    const owner = configOwnerKey(scope, lease);
    const lockKey = `sess:${bound.target.hostId}:${sessionId}`;

    return this.withLock(lockKey, async () => {
      const digest = sha256Hex(platformCanonicalJson([bound, sessionId, bound.instructionDigest, boundConfigRevision ?? null]));
      const existing = this.getIntent(owner, bound.dispatchId, "send");
      if (existing) {
        if (existing.digest !== digest) throw new BridgeError("dispatch/config-mismatch");
        if (existing.state === "accepted" && existing.applied_json) {
          await this.verifySession(deps, existing.workspace_id, sessionId, existing.environment_identity);
          return {
            dispatchId: bound.dispatchId,
            sessionId,
            sendRequestId: bound.sendRequestId,
            applied: JSON.parse(existing.applied_json) as DispatchModelChoice,
            accepted: true,
            revision: existing.revision,
          };
        }
        throw new BridgeError("operation/unknown");
      }

      const now = deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn();
      if (bound.executeBy <= now) throw new BridgeError("permission/denied");

      const identity = this.workspaceIdentity(deps, bound.target.workspaceId);

      if (bound.target.mode === "create") {
        const opened = this.getIntent(owner, bound.dispatchId, "open");
        if (!opened || opened.session_id !== sessionId || opened.bound_config_revision !== boundConfigRevision ||
          opened.environment_identity !== identity || opened.digest !== sha256Hex(platformCanonicalJson(bound))) {
          throw new BridgeError("dsh/target-changed");
        }
      }

      const snap = await this.loadFullCatalog(deps);
      scope.authorize();
      if (snap.catalogRevision !== bound.catalogRevision) throw new BridgeError("dsh/target-changed");
      const hostSelection = await this.validateChoiceOnHost(deps, bound.choice, snap);
      await this.verifySession(deps, bound.target.workspaceId, sessionId, identity);
      const expectedRev = bound.target.mode === "create" ? boundConfigRevision! : bound.configRevision;
      const target = { hostId: bound.target.hostId, workspaceId: bound.target.workspaceId, mode: "continue" as const, sessionId };
      const confirmed = await this.readColdOrLiveSelection(deps, sessionId);
      if (selectionConfigRevision(target, confirmed.selection, confirmed.marker, identity) !== expectedRev ||
          !(confirmed.marker.startsWith("ev:") || confirmed.marker.startsWith("cold:"))) {
        throw new BridgeError("dsh/target-changed");
      }
      await this.verifySession(deps, bound.target.workspaceId, sessionId, identity);
      scope.authorize();
      if (bound.executeBy <= (deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn())) throw new BridgeError("permission/denied");

      // Resolve agent strictly AFTER confirmation checks passed.
      const agent = await deps.sessions.resolveAgent(sessionId) as AgentWithModel;
      if (!agent?.session || !agent.model) throw new BridgeError("dispatch/config-unavailable");
      const current = () => {
        scope.authorize();
        deps.authorize();
        if (deps.agent(sessionId) !== agent || deps.workspaces.archivedSessionIds().includes(sessionId) ||
          deps.workspaces.localSessionEnvironment(sessionId, agent.session)?.identity !== identity) throw new BridgeError("dsh/target-changed");
      };
      const busy = () => agent.status !== "idle" || deps.pending(sessionId) || agent.inbox.nextStep.length > 0 || agent.inbox.nextTurn.length > 0;
      current();
      if (busy()) throw new BridgeError("session/agent-busy");
      if (bound.target.route === "personal") {
        if (!deps.approval?.(agent.session)) throw new BridgeError("permission/denied");
        const liveCursor = await deps.readPersonalCursor?.(scope, sessionId);
        current();
        if (!liveCursor || liveCursor !== cursor) throw new BridgeError("dsh/target-changed");
      }

      const preEvents = snapshotTaskSession(agent.session, sessionId);
      if (!preEvents) throw new BridgeError("dispatch/config-unavailable");
      const currentSel = parseRawSelection(agent.model.current());
      // Activation may turn a passive projection into a live selection at the same exact log cut.
      const currentMarker = confirmed.marker.startsWith("cold:") ? `cold:${preEvents.length - 1}` : eventSelectionMarker(preEvents, currentSel);
      if (selectionConfigRevision(target, currentSel, currentMarker, identity) !== expectedRev) {
        throw new BridgeError("dsh/target-changed");
      }

      // Check jobs conflict (if jobs service present).
      const jobs = deps.jobs?.(sessionId);
      if (Array.isArray(jobs) && jobs.some(j => j.status === "running" || j.status === "stopping")) {
        throw new BridgeError("session/agent-busy");
      }

      const rpcId = configRpcId(owner, bound.target.route, bound.sendRequestId);
      const existingTrace = bound.target.route === "personal"
        ? traceTaskInput(preEvents, rpcId, bound.instructionDigest, agent.session.inheritedEventCount, [], "personal")
        : traceTaskInput(preEvents, rpcId, bound.instructionDigest, agent.session.inheritedEventCount);
      if (existingTrace.status !== "missing") {
        throw new BridgeError("operation/unknown");
      }

      const firstSeq = preEvents.length;
      this.db.prepare(`INSERT INTO dispatch_config_intents(
        owner, dispatch_id, phase, attempt_id, send_request_id, digest, rpc_id, workspace_id, environment_identity,
        session_id, bound_config_revision, first_seq, state, applied_json, requested_json, text_digest, revision, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,1,?)`)
        .run(owner, bound.dispatchId, "send", bound.attemptId, bound.sendRequestId, digest, rpcId,
          bound.target.workspaceId, identity, sessionId, expectedRev, firstSeq, "configuring",
          platformCanonicalJson(bound.choice), bound.instructionDigest, now);
      deps.onPhaseWrite?.("send_configuring", bound.dispatchId);

      // Apply local session selection ONLY when different — NEVER call controller.selectModel!
      const needsSelect = !sameHostSelection(currentSel, hostSelection);
      current();
      if (busy()) throw new BridgeError("session/agent-busy");
      if (bound.executeBy <= (deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn())) throw new BridgeError("permission/denied");
      if (bound.target.route === "personal" && !deps.approval?.(agent.session)) throw new BridgeError("permission/denied");
      if (needsSelect) {
        agent.model.select(hostSelection);
      }
      deps.onPhaseWrite?.("send_selected", bound.dispatchId);

      // Read back and verify strictly. Never rollback someone else's concurrent change!
      const afterSel = parseRawSelection(agent.model.current());
      if (!sameHostSelection(afterSel, hostSelection)) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
        throw new BridgeError("dsh/target-changed");
      }
      const postEvents = snapshotTaskSession(agent.session, sessionId);
      if (!postEvents) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
        throw new BridgeError("operation/unknown");
      }

      // Personal route: strictly accept ONLY our expected model/selection event (zero foreign events!).
      if (bound.target.route === "personal") {
        const delta = postEvents.slice(preEvents.length);
        if (!needsSelect) {
          if (delta.length !== 0) {
            this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
              .run(deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
            throw new BridgeError("dsh/target-changed");
          }
        } else {
          const ev = delta[0];
          const evSel = ev ? parseRawSelection(ev.data) : undefined;
          if (delta.length !== 1 || ev?.type !== "model/selection" || !sameHostSelection(evSel, hostSelection)) {
            this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
              .run(deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
            throw new BridgeError("dsh/target-changed");
          }
        }
      }

      // Re-verify idle, approval, expiry, and authorization immediately before prompt.
      current();
      const beforeSendNow = deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn();
      if (bound.executeBy <= beforeSendNow) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(beforeSendNow, owner, bound.dispatchId);
        throw new BridgeError("permission/denied");
      }
      if (busy()) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(beforeSendNow, owner, bound.dispatchId);
        throw new BridgeError("session/agent-busy");
      }
      if (bound.target.route === "personal" && !deps.approval?.(agent.session)) {
        this.db.prepare("UPDATE dispatch_config_intents SET state='configured', revision=2, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(beforeSendNow, owner, bound.dispatchId);
        throw new BridgeError("permission/denied");
      }

      const applied: DispatchModelChoice = bound.choice;
      this.db.prepare(`UPDATE dispatch_config_intents SET state='sending', applied_json=?, first_seq=?, revision=3, updated_at=?
        WHERE owner=? AND dispatch_id=? AND phase='send'`)
        .run(platformCanonicalJson(applied), postEvents.length, beforeSendNow, owner, bound.dispatchId);
      deps.onPhaseWrite?.("send_reserved", bound.dispatchId);

      try {
        current();
        await deps.sessions.prompt(
          { sessionId, requestId: rpcId, mode: "queue", content: [{ type: "text", text }] },
          current,
        );
        current();
      } catch {
        this.db.prepare("UPDATE dispatch_config_intents SET state='unknown', revision=4, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
          .run(deps.now?.() ?? this.nowFn(), owner, bound.dispatchId);
        throw new BridgeError("operation/unknown");
      }

      const doneAt = deps.now?.() ?? this.nowFn();
      this.db.prepare("UPDATE dispatch_config_intents SET state='accepted', revision=4, updated_at=? WHERE owner=? AND dispatch_id=? AND phase='send'")
        .run(doneAt, owner, bound.dispatchId);
      deps.onPhaseWrite?.("send_accepted", bound.dispatchId);

      current();
      if (!sameDispatchModelChoice(applied, bound.choice)) throw new BridgeError("dispatch/config-mismatch");
      return {
        dispatchId: bound.dispatchId,
        sessionId,
        sendRequestId: bound.sendRequestId,
        applied,
        accepted: true,
        revision: 4,
      };
    });
  }

  async inspect(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigInspectReply> {
    const args = parseDshConfigInspectArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    const lease = this.assertConfigLease(scope, "dispatch/inspect");
    const owner = configOwnerKey(scope, lease);
    const intent = this.getAnyIntent(owner, args.dispatchId, args.attemptId, args.sendRequestId);
    const now = deps.now?.() ?? scope.trustedNow?.() ?? this.nowFn();
    if (!intent) {
      return { delivery: "prepared", revision: 1, verification: "pending", observedAt: now };
    }
    const requested = JSON.parse(intent.requested_json) as DispatchModelChoice;
    const applied = intent.applied_json ? JSON.parse(intent.applied_json) as DispatchModelChoice : undefined;
    if (args.sessionId && args.sessionId !== intent.session_id) throw new BridgeError("dsh/target-changed");
    const sessionId = intent.session_id ?? undefined;
    if (sessionId) await this.verifySession(deps, intent.workspace_id, sessionId, intent.environment_identity);
    scope.authorize();
    const deliveryMap: Record<string, DispatchDelivery> = {
      creating: "unknown",
      created: "created",
      configuring: "unknown",
      configured: "configured",
      sending: "unknown",
      accepted: "accepted",
      unknown: "unknown",
    };
    const delivery: DispatchDelivery = deliveryMap[intent.state] ?? "unknown";
    const baseReply: DshConfigInspectReply = {
      delivery,
      ...(sessionId ? { sessionId } : {}),
      revision: intent.revision,
      ...(applied ? { applied } : {}),
      verification: "pending",
      observedAt: now,
      ...(intent.bound_config_revision ? { boundConfigRevision: intent.bound_config_revision } : {}),
    };
    if (!sessionId || intent.phase !== "send" || intent.first_seq < 0) return baseReply;

    // Pure read-only: NEVER call resolveAgent to wake a cold session!
    const live = deps.agent(sessionId) as AgentWithModel | undefined;
    if (!live) {
      return { ...baseReply, verification: "unknown", reasonCode: "session_cold" };
    }
    const events = snapshotTaskSession(live.session, sessionId);
    if (!events) {
      return { ...baseReply, verification: "unknown", reasonCode: "snapshot_unavailable" };
    }
    if (!intent.text_digest) {
      return { ...baseReply, verification: "unknown", reasonCode: "missing_text_digest" };
    }
    const proof = collectActualCallsEvidence(
      events,
      intent.rpc_id,
      intent.text_digest,
      live.session.inheritedEventCount ?? 0,
      intent.first_seq,
      requested,
      lease.payload.route,
    );
    if (proof.executionEnded) {
      const saved = await deps.flush?.(live.session);
      await this.verifySession(deps, intent.workspace_id, sessionId, intent.environment_identity);
      scope.authorize();
      if (saved !== true || deps.agent(sessionId) !== live || live.session.seq !== events.length) {
        return { ...baseReply, verification: "unknown", reasonCode: "snapshot_unavailable" };
      }
    }
    const pendingInteraction = deps.pending(sessionId);
    const busy = live.status === "running" || pendingInteraction || live.inbox.nextStep.length > 0 || live.inbox.nextTurn.length > 0;
    const includePending = scope.dispatchWatchClient === true;
    if (proof.trace.status === "missing") {
      return {
        ...baseReply,
        delivery: intent.state === "configured" ? "configured" : intent.state === "created" ? "created" : "unknown",
        verification: intent.state === "accepted" ? "unknown" : "pending",
        executionEnded: intent.state === "configured" || intent.state === "created",
        sessionBusy: busy,
        ...(includePending ? { pendingInteraction } : {}),
        ...(intent.state === "configured" ? { reasonCode: "configured_not_sent" } : {}),
      };
    }
    const limit = args.limit ?? BOT_DISPATCH_ACTUAL_MAX_INLINE;
    const start = args.cursor ? Number.parseInt(args.cursor.replace(/^c_/u, ""), 10) : 0;
    if (!Number.isSafeInteger(start) || start < 0 || (args.cursor && !/^c_\d+$/u.test(args.cursor))) {
      throw new BridgeError("protocol/args-invalid");
    }
    const page = proof.actual.slice(start, start + limit);
    const nextCursor = start + page.length < proof.actual.length ? `c_${start + page.length}` : undefined;
    return {
      delivery: "accepted",
      sessionId,
      revision: Math.max(intent.revision, (("sourceSeq" in proof.trace ? proof.trace.sourceSeq : undefined) ?? 0) + 1),
      ...(applied ? { applied } : {}),
      actual: page,
      actualTruncated: proof.actual.length > page.length || start > 0,
      ...(nextCursor ? { nextCursor } : {}),
      verification: proof.verification,
      ...(proof.runId ? { runId: proof.runId } : {}),
      observedAt: now,
      ...(intent.bound_config_revision ? { boundConfigRevision: intent.bound_config_revision } : {}),
      executionEnded: proof.executionEnded,
      ...(proof.turnOutcome ? { turnOutcome: proof.turnOutcome } : {}),
      sessionBusy: busy,
      ...(includePending ? { pendingInteraction } : {}),
      ...(proof.files.length ? { files: proof.files } : {}),
      ...(proof.reasonCode ? { reasonCode: proof.reasonCode } : {}),
    };
  }
}

interface DispatchWatcher {
  readonly key: string;
  readonly connectionId: string;
  readonly owner: string;
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly sessionId: string;
  readonly authorize: () => void;
}

const MAX_DISPATCH_WATCHERS_PER_CONNECTION = 64;
const MAX_DISPATCH_WATCHERS_TOTAL = 512;

/**
 * In-memory, lease-scoped watcher registry bridging live `session/event` and
 * `PendingService` transitions into zero-content `dispatch/changed` hint frames.
 * Never wakes cold sessions; Bot Runtime always follows a hint with authoritative `dispatch/inspect`.
 */
export class DispatchWatchRegistry {
  private readonly watchers = new Map<string, DispatchWatcher>();
  private readonly bySession = new Map<string, Set<string>>();
  private readonly byConnection = new Map<string, Set<string>>();
  private readonly sendEvent: (connectionId: string, event: DshDispatchChangedEvent) => boolean;
  private readonly nowFn: () => number;
  private syntheticSeq = 0;

  constructor(
    sendEvent: (connectionId: string, event: DshDispatchChangedEvent) => boolean,
    now: () => number = Date.now,
  ) {
    this.sendEvent = sendEvent;
    this.nowFn = now;
  }

  register(
    scope: BotDshRequestScope,
    rawArgs: unknown,
    verify: (owner: string, dispatchId: string, attemptId: string, sendRequestId: string, sessionId: string) => boolean,
    authorize: () => void,
  ): DshDispatchWatchReply {
    const args = parseDshDispatchWatchArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    scope.authorize();
    const lease = scope.configLease;
    if (!scope.configScope || !lease || !lease.payload.allowedMethods.includes("dispatch/inspect")) {
      throw new BridgeError("permission/denied");
    }
    const owner = configOwnerKey(scope, lease);
    if (!verify(owner, args.dispatchId, args.attemptId, args.sendRequestId, args.sessionId)) {
      throw new BridgeError("dsh/target-changed");
    }
    const key = `${scope.connectionId}\0${args.dispatchId}\0${args.attemptId}`;
    const existing = this.watchers.get(key);
    if (!existing) {
      const connSet = this.byConnection.get(scope.connectionId);
      if ((connSet?.size ?? 0) >= MAX_DISPATCH_WATCHERS_PER_CONNECTION || this.watchers.size >= MAX_DISPATCH_WATCHERS_TOTAL) {
        throw new BridgeError("transport/rate-limited");
      }
    }
    if (existing && existing.sessionId !== args.sessionId) {
      this.removeKey(key);
    }
    const watcher: DispatchWatcher = {
      key,
      connectionId: scope.connectionId,
      owner,
      dispatchId: args.dispatchId,
      attemptId: args.attemptId,
      sendRequestId: args.sendRequestId,
      sessionId: args.sessionId,
      authorize: () => {
        authorize();
        if (!verify(owner, args.dispatchId, args.attemptId, args.sendRequestId, args.sessionId)) {
          throw new BridgeError("dsh/target-changed");
        }
      },
    };
    this.watchers.set(key, watcher);
    let sess = this.bySession.get(args.sessionId);
    if (!sess) { sess = new Set(); this.bySession.set(args.sessionId, sess); }
    sess.add(key);
    let conn = this.byConnection.get(scope.connectionId);
    if (!conn) { conn = new Set(); this.byConnection.set(scope.connectionId, conn); }
    conn.add(key);
    return {
      watching: true,
      dispatchId: args.dispatchId,
      attemptId: args.attemptId,
      sessionId: args.sessionId,
    };
  }

  unregister(scope: BotDshRequestScope, rawArgs: unknown): DshDispatchUnwatchReply {
    const args = parseDshDispatchUnwatchArgs(rawArgs);
    if (!args) throw new BridgeError("protocol/args-invalid");
    this.removeKey(`${scope.connectionId}\0${args.dispatchId}\0${args.attemptId}`);
    return { unwatched: true };
  }

  removeConnection(connectionId: string): void {
    const keys = this.byConnection.get(connectionId);
    if (!keys) return;
    for (const key of [...keys]) this.removeKey(key);
  }

  removeSession(sessionId: string): void {
    const keys = this.bySession.get(sessionId);
    if (keys) for (const key of [...keys]) this.removeKey(key);
  }

  clear(): void {
    this.watchers.clear();
    this.bySession.clear();
    this.byConnection.clear();
  }

  private removeKey(key: string): void {
    const watcher = this.watchers.get(key);
    if (!watcher) return;
    this.watchers.delete(key);
    const sess = this.bySession.get(watcher.sessionId);
    if (sess) {
      sess.delete(key);
      if (sess.size === 0) this.bySession.delete(watcher.sessionId);
    }
    const conn = this.byConnection.get(watcher.connectionId);
    if (conn) {
      conn.delete(key);
      if (conn.size === 0) this.byConnection.delete(watcher.connectionId);
    }
  }

  private emit(sessionId: string, eventKind: DshDispatchWatchEventKind, seq: number, at: number): void {
    const keys = this.bySession.get(sessionId);
    if (!keys || keys.size === 0) return;
    const safeSeq = Number.isSafeInteger(seq) && seq >= 0 ? seq : 0;
    const safeAt = Number.isSafeInteger(at) && at > 0 ? at : this.nowFn();
    for (const key of [...keys]) {
      const watcher = this.watchers.get(key);
      if (!watcher) continue;
      try {
        watcher.authorize();
      } catch {
        this.removeKey(key);
        continue;
      }
      const ok = this.sendEvent(watcher.connectionId, {
        t: "event",
        event: "dispatch/changed",
        schemaVersion: 1,
        dispatchId: watcher.dispatchId,
        attemptId: watcher.attemptId,
        sessionId: watcher.sessionId,
        eventKind,
        seq: safeSeq,
        at: safeAt,
      });
      if (!ok) this.removeKey(key);
    }
  }

  onSessionEvent(input: unknown, raw: unknown): void {
    if (this.bySession.size === 0) return;
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const session = input as Row;
    const rawHeader = session.header;
    if (!rawHeader || typeof rawHeader !== "object" || Array.isArray(rawHeader)) return;
    const header = rawHeader as Row;
    const event = asRow(raw);
    const sessionId = typeof session.id === "string" ? session.id : "";
    if (!sessionId || !this.bySession.has(sessionId)) return;
    if (header.id !== sessionId) return;
    if (header.origin === "subagent" || (typeof header.delegationDepth === "number" && header.delegationDepth > 0)) return;
    const seq = typeof event.seq === "number" && Number.isSafeInteger(event.seq) && event.seq >= 0 ? event.seq : -1;
    if (seq < 0) return;
    if (typeof session.firstLiveSeq === "number" && Number.isSafeInteger(session.firstLiveSeq) && seq < session.firstLiveSeq) return;
    let eventKind: DshDispatchWatchEventKind | undefined;
    if (event.type === "step/start") eventKind = "step_start";
    else if (event.type === "assistant/message") eventKind = "assistant_message";
    else if (event.type === "turn/end") {
      const reason = asRow(asRow(event.data).reason);
      if (reason.kind === "forked") return;
      eventKind = "turn_end";
    } else {
      return;
    }
    const at = typeof event.time === "number" && Number.isSafeInteger(event.time) && event.time > 0 ? event.time : this.nowFn();
    this.emit(sessionId, eventKind, seq, at);
  }

  onPendingChange(sessionId: string, state: "needs_user" | "pending_resolved"): void {
    if (!this.bySession.has(sessionId)) return;
    this.emit(sessionId, state, ++this.syntheticSeq, this.nowFn());
  }
}
