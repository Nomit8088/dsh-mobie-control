/**
 * Plan 1 real host adapter inside `@dsh-mobile/bridge` (decisions D7–D9). R11 simplifies the temporary authority
 * fence (no active stop; the execution lease bounds live Bot work) and cancels only the Bot's own running turn (N5-3).
 * T4: with `resourceClaims` the host never calls `agent.cancel` or `sessionController.cancel` on its own. DSH
 * 0.2.2-rc.4 has no atomic stop of one exact turn, so a still-running Bot turn of a managed root stays frozen with its
 * claim held and is recorded as stop-undelivered until its own trace ends.
 *
 *
 * - Zero DeepSeek Harness source modifications; operates solely on public Cordis
 *   APIs shipped in DSH 0.2.2-rc.4 (`ctx.sessionController`, `ctx.sessions`,
 *   `ctx.agents`, `ctx.sessionPersistence`, `ctx.workspaceRegistry`) while
 *   remaining compatible with 0.3.0-rc.1.
 * - Single-user full native capability model (D7/D8): skills are governed
 *   uniformly by Gateway skill sync, and Bot-dispatched sessions retain full
 *   native DSH capabilities (no kernel `TaskOrigin` action/skill/bash narrowing).
 * - Retains the complete R8 reliability & fail-closed safety skeleton:
 *   - `TaskJournal` idempotent dedup, argument conflict refusal, and digest-only
 *     read-only status parity (U3);
 *   - U1 pre-turn queued cancellation (`agent/inbox/spliced { outcome: 'canceled' }`
 *     mapped to turnless `cancelled` with monotonic `sourceSeq`) and P0-05 crash
 *     recovery native `interrupted` turn closers (with per-root error isolation;
 *     withdrawn/expired roots never write to session logs);
 *   - U2 35 s monotonic execution lease anchored to `PlatformPlane.controlPollAgeMs`
 *     with autonomous disconnect stop, live `agent.inbox.remove`/`agent.cancel` +
 *     `whenIdle()` drain, pre-delivery tombstones, and 1 s withdrawal retry.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { BridgeError } from "@dsh-mobile/protocol";
import { TaskJournal, taskHash, taskRefusal } from "@dsh-mobile/protocol/task-journal";
import { HostCommands } from "./task-host.js";
export const DEFAULT_CORDIS_TASK_LEASE_WINDOW_MS = 35_000;
export const MAX_CORDIS_TASK_LEASE_TTL_MS = 60_000;
/**
 * How long a task session stays readable for `/mobile/bot-v2` read methods after its last recorded activity
 * (the newest bind/submit `expiresAt`). Revocation, tombstones and grant rotation end reads immediately.
 */
export const TASK_READ_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const ALL_TASK_ACTIONS = ["discuss", "inspect", "test", "writeCode", "publishMR"];
const SCOPE_FIELDS = ["platformId", "accountId", "nodeId", "botId", "spaceId"];
const VALID_TOKEN = /^[\w.:@+-]{1,256}$/;
const UNSAFE_TITLE = /(?:^|\s)(?:\/|[a-z]:[\\/]|\\\\)|[\x00-\x1f]/iu;
const TERMINAL_PHASES = new Set(["completed", "failed", "cancelled"]);
const MAX_DIAGNOSTIC_ERRORS = 200;
const CANCEL_IDLE_DRAIN_MS = 3_000;
/** Retry schedule for roots recovery had to skip (R3 N3-2): exponential backoff capped at 5 minutes. */
const UNRECOVERED_RETRY_INITIAL_MS = 5_000;
const UNRECOVERED_RETRY_MAX_MS = 300_000;
const CLOSER_TEXT_INTERRUPTED = {
    started: "The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.",
    notStarted: "The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.",
};
const denied = () => { throw new BridgeError("permission/denied"); };
function need(ok) { if (!ok)
    denied(); }
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
function pushBounded(target, item, max = MAX_DIAGNOSTIC_ERRORS) {
    target.push(item);
    if (target.length > max)
        target.splice(0, target.length - max);
}
/** @deprecated Only for callers of the older adapter. A thrown error never proves non-execution. */
export class TaskResourcesBlockedError extends Error {
    state;
    reason;
    kind;
    constructor(blocked) {
        super(`task resources ${blocked.state}: ${blocked.reason}${blocked.kind ? `/${blocked.kind}` : ""}`);
        this.name = "TaskResourcesBlockedError";
        this.state = blocked.state;
        this.reason = blocked.reason;
        if (blocked.kind)
            this.kind = blocked.kind;
    }
}
function transaction(db, run) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const out = run();
        db.exec("COMMIT");
        return out;
    }
    catch (error) {
        if (db.isTransaction)
            db.exec("ROLLBACK");
        throw error;
    }
}
function extractUserMessageText(content) {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content
        .filter((p) => Boolean(p && typeof p === "object" && p.type === "text" && typeof p.text === "string"))
        .map(p => p.text)
        .join("");
}
function extractSummaryTitle(item) {
    if (typeof item.title === "string")
        return item.title;
    const proj = item.projections;
    return proj?.values?.title;
}
function sanitizeDisplayTitle(raw, fallback) {
    const cleaned = typeof raw === "string" ? raw.replace(/[\x00-\x1f]/gu, " ").trim() : "";
    if (!cleaned || cleaned.length > 512 || UNSAFE_TITLE.test(cleaned))
        return fallback;
    return cleaned;
}
function isAlreadyOwnedError(error) {
    if (!error || typeof error !== "object")
        return false;
    const rec = error;
    const name = typeof rec.name === "string" ? rec.name : "";
    const code = typeof rec.code === "string" ? rec.code : "";
    const msg = typeof rec.message === "string" ? rec.message : "";
    return name === "SessionAlreadyOwnedError" || code === "SESSION_ALREADY_OWNED" || /already owned/iu.test(msg);
}
function isSessionNotFoundError(error) {
    if (!error || typeof error !== "object")
        return false;
    const rec = error;
    return rec.code === "session/not-found" || (typeof rec.message === "string" && /session\/not-found|not found/iu.test(rec.message));
}
/**
 * Pure TypeScript equivalent of `@deepseek-ai/dsh-session/repair`'s `interruptedTurnClosers`.
 * Emits DSH 0.2.2-rc.4+ wire-valid synthetic `tool/result`, `step/end`, and `turn/end` events.
 */
export function buildInterruptedTurnClosers(events) {
    let openTurn = null;
    let openStep = null;
    const pendingCalls = new Map();
    for (const event of events) {
        switch (event.type) {
            case "turn/start":
                openTurn = typeof event.data.turn === "number" ? event.data.turn : null;
                openStep = null;
                pendingCalls.clear();
                break;
            case "turn/end":
                openTurn = null;
                openStep = null;
                pendingCalls.clear();
                break;
            case "step/start":
                openStep = typeof event.data.step === "number" ? event.data.step : null;
                break;
            case "step/end":
                openStep = null;
                pendingCalls.clear();
                break;
            case "assistant/message": {
                const turn = event.data.turn;
                const step = event.data.step;
                const msg = event.data.message;
                if (typeof turn === "number" && typeof step === "number" && Array.isArray(msg?.content)) {
                    for (const block of msg.content) {
                        if (block && typeof block === "object" && block.type === "tool-call") {
                            const callId = block.id;
                            if (typeof callId === "string" && callId.length > 0) {
                                pendingCalls.set(callId, { turn, step });
                            }
                        }
                    }
                }
                break;
            }
            case "tool/call": {
                const callId = event.data.callId;
                if (typeof callId === "string") {
                    const entry = pendingCalls.get(callId);
                    if (entry)
                        entry.callSeq = event.seq;
                }
                break;
            }
            case "tool/result": {
                const msg = event.data.message;
                const callId = typeof msg?.source?.callId === "string" ? msg.source.callId
                    : typeof msg?.toolCallId === "string" ? msg.toolCallId : undefined;
                if (callId !== undefined) {
                    const entry = pendingCalls.get(callId);
                    if (event.surfaceOp === "append" && entry && entry.turn === event.data.turn && entry.step === event.data.step) {
                        pendingCalls.delete(callId);
                    }
                }
                break;
            }
            default:
                break;
        }
    }
    const last = events.at(-1);
    if (openTurn === null || !last)
        return [];
    let seq = last.seq + 1;
    const time = last.time;
    const closers = [];
    for (const [callId, { turn, step, callSeq }] of pendingCalls) {
        const started = callSeq !== undefined;
        const message = {
            id: `interrupted-tool-result-${callId}-${seq}`,
            role: "tool",
            toolCallId: callId,
            isError: true,
            source: { kind: "tool", callId },
            content: [{ type: "text", text: started ? CLOSER_TEXT_INTERRUPTED.started : CLOSER_TEXT_INTERRUPTED.notStarted }],
        };
        closers.push({
            type: "tool/result",
            seq: seq++,
            time,
            data: {
                turn,
                step,
                message,
                error: started
                    ? { name: "ToolOutcomeUnknownError", code: "TOOL_OUTCOME_UNKNOWN" }
                    : { name: "ToolNotStartedError", code: "TOOL_NOT_STARTED" },
            },
            surfaceOp: "append",
            ...(started ? { sourceEventSeqs: [callSeq] } : {}),
        });
    }
    if (openStep !== null) {
        closers.push({ type: "step/end", seq: seq++, time, data: { turn: openTurn, step: openStep } });
    }
    closers.push({ type: "turn/end", seq: seq++, time, data: { turn: openTurn, reason: { kind: "interrupted" } } });
    return closers;
}
/**
 * Inspect a DSH 0.2.2-rc.4+ session event log for one exact `(requestId, textDigest)`.
 * Replays inbox splices and turn boundaries without relying on private DSH internals.
 */
export function inspectCordisTaskEvents(events, requestId, textDigest, inheritedEventCount = 0) {
    const inbox = { "next-turn": [], "next-step": [] };
    let openTurn = null;
    let matchedMessageId;
    let insertSeq;
    let cancelSeq;
    let claimedTurn;
    let claimedSeq;
    let turnEnd;
    for (let i = 0; i < events.length; i++) {
        const event = events[i];
        if (!Number.isSafeInteger(event.seq) || event.seq !== i)
            return { status: "corrupted" };
        const own = event.seq >= inheritedEventCount;
        const data = event.data;
        if (!data || typeof data !== "object")
            return { status: "corrupted" };
        switch (event.type) {
            case "turn/start": {
                if (typeof data.turn !== "number" || !Number.isSafeInteger(data.turn))
                    return { status: "corrupted" };
                openTurn = data.turn;
                break;
            }
            case "agent/inbox/spliced": {
                const target = data.target;
                if (target !== "next-turn" && target !== "next-step")
                    return { status: "corrupted" };
                const start = data.start;
                const removedCount = data.removedCount === undefined ? 0 : data.removedCount;
                const inserted = data.inserted;
                if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0
                    || typeof removedCount !== "number" || !Number.isSafeInteger(removedCount) || removedCount < 0
                    || start + removedCount > inbox[target].length || !Array.isArray(inserted)) {
                    return { status: "corrupted" };
                }
                const removed = inbox[target].splice(start, removedCount, ...inserted);
                if (own) {
                    if (matchedMessageId !== undefined && removed.some(m => m?.id === matchedMessageId)) {
                        if (data.outcome === "canceled") {
                            if (claimedTurn === undefined)
                                cancelSeq = event.seq;
                        }
                        else if (openTurn !== null && claimedTurn === undefined) {
                            claimedTurn = openTurn;
                            claimedSeq = event.seq;
                        }
                    }
                    for (const rawMsg of inserted) {
                        if (!rawMsg || typeof rawMsg !== "object")
                            continue;
                        const src = rawMsg.source;
                        if ((src?.kind === "user" || src?.kind === "retry") && src.rpcId === requestId) {
                            if (sha256(extractUserMessageText(rawMsg.content)) !== textDigest)
                                return { status: "corrupted" };
                            if (matchedMessageId === undefined) {
                                matchedMessageId = rawMsg.id;
                                insertSeq = event.seq;
                            }
                        }
                    }
                }
                break;
            }
            case "user/message": {
                if (!own)
                    break;
                const msg = data;
                const src = msg.source;
                if ((src?.kind === "user" || src?.kind === "retry") && src.rpcId === requestId) {
                    if (sha256(extractUserMessageText(msg.content)) !== textDigest)
                        return { status: "corrupted" };
                    if (matchedMessageId === undefined) {
                        matchedMessageId = msg.id;
                        insertSeq = event.seq;
                    }
                    if (openTurn !== null && claimedTurn === undefined) {
                        claimedTurn = openTurn;
                        claimedSeq = event.seq;
                    }
                }
                break;
            }
            case "turn/end": {
                if (typeof data.turn !== "number" || !Number.isSafeInteger(data.turn))
                    return { status: "corrupted" };
                if (own && claimedTurn !== undefined && data.turn === claimedTurn && turnEnd === undefined) {
                    const reason = data.reason;
                    turnEnd = {
                        turn: data.turn,
                        seq: event.seq,
                        reasonKind: typeof reason?.kind === "string" ? reason.kind : "error",
                    };
                }
                openTurn = null;
                break;
            }
            default:
                break;
        }
    }
    if (turnEnd !== undefined && claimedTurn !== undefined) {
        const status = turnEnd.reasonKind === "completed" ? "completed"
            : turnEnd.reasonKind === "aborted" ? "cancelled" : "failed";
        return { status, messageId: matchedMessageId, insertSeq, sourceSeq: turnEnd.seq, turnId: String(claimedTurn), openTurn };
    }
    if (claimedTurn !== undefined && claimedSeq !== undefined) {
        return { status: "running", messageId: matchedMessageId, insertSeq, sourceSeq: claimedSeq, turnId: String(claimedTurn), openTurn };
    }
    if (cancelSeq !== undefined) {
        return { status: "cancelled", messageId: matchedMessageId, insertSeq, sourceSeq: cancelSeq, openTurn };
    }
    if (matchedMessageId !== undefined && insertSeq !== undefined) {
        const nextTurnIdx = inbox["next-turn"].findIndex(m => m?.id === matchedMessageId);
        if (nextTurnIdx >= 0) {
            return { status: "queued", messageId: matchedMessageId, insertSeq, sourceSeq: insertSeq, inboxTarget: "next-turn", inboxIndex: nextTurnIdx, openTurn };
        }
        const nextStepIdx = inbox["next-step"].findIndex(m => m?.id === matchedMessageId);
        if (nextStepIdx >= 0) {
            return { status: "queued", messageId: matchedMessageId, insertSeq, sourceSeq: insertSeq, inboxTarget: "next-step", inboxIndex: nextStepIdx, openTurn };
        }
        return { status: "missing", messageId: matchedMessageId, insertSeq, openTurn };
    }
    return { status: "missing", openTurn };
}
/**
 * Build the native DSH `agent/inbox/spliced` cancel closer for a pre-turn queued command (U1).
 */
export function buildCanceledInboxClosers(events, requestId, textDigest, inheritedEventCount = 0) {
    const trace = inspectCordisTaskEvents(events, requestId, textDigest, inheritedEventCount);
    const last = events.at(-1);
    if (trace.status !== "queued" || trace.openTurn !== null || trace.inboxTarget === undefined
        || trace.inboxIndex === undefined || !last) {
        return null;
    }
    return [{
            type: "agent/inbox/spliced",
            seq: last.seq + 1,
            time: last.time,
            data: {
                target: trace.inboxTarget,
                start: trace.inboxIndex,
                removedCount: 1,
                inserted: [],
                outcome: "canceled",
            },
        }];
}
/**
 * Bridge-native Plan 1 host adapter backed directly by DSH's public Cordis APIs.
 * Implements `BridgeTaskCommands` (`run`) and `task/discover` inventory projection.
 */
export class CordisTaskHost {
    db;
    journal;
    instance = randomUUID();
    retryErrors = [];
    renewErrors = [];
    options;
    disposeQuestionGuard;
    monoNow;
    actions;
    leaseWindowMs;
    leases = new Map();
    inFlightSubmits = new Map();
    pendingWithdrawals = new Set();
    /** T4: managed roots whose needed stop was not delivered (in memory; every stop path recomputes it). */
    stopUndelivered = new Map();
    /** Roots that recovery could not process yet (`no-persistence`, `already-owned`) and retries with backoff (R2 N-9 / R3 N3-2). */
    unrecoveredRoots = new Set();
    unrecoveredRetryAt = 0;
    unrecoveredBackoffMs = UNRECOVERED_RETRY_INITIAL_MS;
    lastSkipped = new Set();
    lastSkippedKey = "";
    sessionLocks = new Map();
    renewTimer;
    retryTimer;
    renewing = false;
    retrying = false;
    recovering = false;
    recovered = false;
    closed = false;
    constructor(options) {
        this.options = options;
        this.monoNow = options.monoNow ?? (() => performance.now());
        this.actions = [...(options.actions ?? ALL_TASK_ACTIONS)];
        this.leaseWindowMs = options.leaseWindowMs ?? DEFAULT_CORDIS_TASK_LEASE_WINDOW_MS;
        if (!Number.isSafeInteger(this.leaseWindowMs) || this.leaseWindowMs < 1 || this.leaseWindowMs > MAX_CORDIS_TASK_LEASE_TTL_MS) {
            throw new Error("CordisTaskHost: invalid leaseWindowMs");
        }
        mkdirSync(dirname(options.dbPath), { recursive: true });
        this.db = new DatabaseSync(options.dbPath, { timeout: 5_000 });
        this.db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL");
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS cordis_task_environments (
        account TEXT NOT NULL, workspace TEXT NOT NULL, revision INTEGER NOT NULL, identity TEXT NOT NULL,
        PRIMARY KEY(account,workspace)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cordis_task_bindings (
        session_id TEXT PRIMARY KEY,
        command_id TEXT NOT NULL UNIQUE,
        request_id TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL,
        actor TEXT NOT NULL,
        account_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        grant_epoch INTEGER NOT NULL,
        actions TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        created_on_host INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cordis_task_roots (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        actor TEXT NOT NULL,
        workspace TEXT NOT NULL,
        grant_epoch INTEGER NOT NULL,
        instance TEXT NOT NULL,
        lease_expires INTEGER,
        withdrawn INTEGER NOT NULL DEFAULT 0,
        expired INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        interrupted TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cordis_task_ops (
        command_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        grant_epoch INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        payload_digest TEXT NOT NULL,
        text_digest TEXT NOT NULL,
        actions TEXT NOT NULL,
        closure TEXT,
        closed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cordis_task_tombstones (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        reason TEXT NOT NULL CHECK(reason IN ('withdrawn','expired','recover-error')),
        created_at INTEGER NOT NULL
      ) STRICT;
    `);
        if (options.resourceClaims) {
            // P5: one row per submitted command. `claim` is the exact ledger handle (ownerRunId = request_id) and `digest`
            // its sha256; `releasable` records that the original run was proven finished or stopped. Created only when
            // claims are configured so the default schema stays unchanged.
            this.db.exec(`
        CREATE TABLE IF NOT EXISTS cordis_task_claim_intents (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT NOT NULL UNIQUE,
          body TEXT NOT NULL, digest TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('pending','started','busy','unverified'))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS cordis_task_claims (
          command_id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL UNIQUE,
          session_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('acquiring','held','refused','released')),
          claim TEXT,
          digest TEXT,
          releasable INTEGER NOT NULL DEFAULT 0,
          reason TEXT,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
        }
        this.journal = new TaskJournal(this.db);
        this.disposeQuestionGuard = options.tools?.guard?.(({ name, agent }) => {
            if (name !== "ask_user_question" && name !== "request_user_input_async")
                return;
            const session = agent?.session;
            if (!session || !this.isDbOpen())
                return;
            const ops = this.db.prepare("SELECT request_id, text_digest FROM cordis_task_ops WHERE session_id=? AND closed=0")
                .all(session.id);
            if (!ops.length)
                return;
            // A queued Bot message can share a session with an owner turn.
            const live = session.snapshotEvents ? session : this.options.sessions?.()?.get(session.id) ?? this.options.agents?.()?.get(session.id)?.session;
            const events = live?.snapshotEvents?.(0);
            if (events && ops.some(op => inspectCordisTaskEvents(events, op.request_id, op.text_digest, live?.inheritedEventCount).status === "running")) {
                return "Interactive questions are unavailable during a Bot turn. Return any clarification request in your final response.";
            }
        });
    }
    /** True once startup crash recovery has completed under valid authority and trusted time. */
    get isRecovered() {
        return this.recovered;
    }
    isDbOpen() {
        return !this.closed && this.db.isOpen;
    }
    trustedTime() {
        if (this.options.time) {
            const sample = this.options.time();
            return { now: sample.now, trusted: sample.trusted === true && Number.isSafeInteger(sample.now) };
        }
        const now = (this.options.now ?? Date.now)();
        return { now, trusted: Number.isSafeInteger(now) };
    }
    requireTrustedNow() {
        const sample = this.trustedTime();
        need(sample.trusted);
        return sample.now;
    }
    diagnosticNow() {
        const sample = this.trustedTime();
        return Number.isSafeInteger(sample.now) ? sample.now : Date.now();
    }
    isAuthorityReady() {
        if (this.options.authorityReady) {
            try {
                return this.options.authorityReady() === true;
            }
            catch {
                return false;
            }
        }
        return true;
    }
    safeGrant(accountId, nodeId) {
        const state = this.grantState(accountId, nodeId);
        return state.state === "granted" ? state.epoch : undefined;
    }
    /** Classify the applied grant; temporary fences never read as revocations (R2 N-1). */
    grantState(accountId, nodeId) {
        if (!this.isAuthorityReady() || !this.trustedTime().trusted)
            return { state: "unavailable" };
        if (this.options.grantState) {
            try {
                const state = this.options.grantState(accountId, nodeId);
                if (state?.state === "granted") {
                    return Number.isSafeInteger(state.epoch) ? state : { state: "unavailable" };
                }
                return state?.state === "revoked" ? state : { state: "unavailable" };
            }
            catch {
                return { state: "unavailable" };
            }
        }
        let epoch;
        try {
            epoch = this.options.grant(accountId, nodeId);
        }
        catch {
            return { state: "unavailable" };
        }
        return typeof epoch === "number" && Number.isSafeInteger(epoch) ? { state: "granted", epoch } : { state: "revoked" };
    }
    /** `same` while the expected epoch is applied, `changed` on a definite revocation or rotation, else `unavailable`. */
    grantMatch(accountId, nodeId, expectedEpoch) {
        const state = this.grantState(accountId, nodeId);
        if (state.state === "unavailable")
            return "unavailable";
        return state.state === "granted" && state.epoch === expectedEpoch ? "same" : "changed";
    }
    withSessionLock(sessionId, fn) {
        const prev = this.sessionLocks.get(sessionId) ?? Promise.resolve();
        const next = prev.then(fn, fn);
        // The chain tail must never reject: callers own `next`, so an unhandled `cleanup` rejection
        // would surface as a process-level unhandledRejection inside the DSH host.
        const cleanup = next.then(() => undefined, () => undefined).finally(() => {
            if (this.sessionLocks.get(sessionId) === cleanup)
                this.sessionLocks.delete(sessionId);
        });
        this.sessionLocks.set(sessionId, cleanup);
        return next;
    }
    isWorkspaceKnown(workspaceId) {
        const reg = this.options.workspaceRegistry?.();
        if (reg)
            return reg.get(workspaceId) !== undefined;
        return this.options.allowedWorkspaceIds?.().has(workspaceId) === true;
    }
    isSessionArchived(sessionId) {
        const reg = this.options.workspaceRegistry?.();
        return reg ? reg.archivedSessionIds.includes(sessionId) : false;
    }
    isSessionInWorkspace(workspaceId, sessionId) {
        const reg = this.options.workspaceRegistry?.();
        if (!reg)
            return this.options.allowedWorkspaceIds?.().has(workspaceId) === true;
        const ws = reg.get(workspaceId);
        return Boolean(ws && ws.sessionIds.includes(sessionId));
    }
    getBindingByCommand(commandId) {
        if (!this.isDbOpen())
            return undefined;
        const row = this.db.prepare("SELECT * FROM cordis_task_bindings WHERE command_id=?").get(commandId);
        return row ? { ...row } : undefined;
    }
    getBindingBySession(sessionId) {
        if (!this.isDbOpen())
            return undefined;
        const row = this.db.prepare("SELECT * FROM cordis_task_bindings WHERE session_id=?").get(sessionId);
        return row ? { ...row } : undefined;
    }
    getRoot(sessionId) {
        if (!this.isDbOpen())
            return undefined;
        const row = this.db.prepare("SELECT * FROM cordis_task_roots WHERE session_id=?").get(sessionId);
        return row ? { ...row } : undefined;
    }
    getOpByCommand(commandId) {
        if (!this.isDbOpen())
            return undefined;
        const row = this.db.prepare("SELECT * FROM cordis_task_ops WHERE command_id=?").get(commandId);
        return row ? { ...row } : undefined;
    }
    getTombstone(sessionId) {
        if (!this.isDbOpen())
            return undefined;
        const row = this.db.prepare("SELECT session_id, reason FROM cordis_task_tombstones WHERE session_id=?").get(sessionId);
        return row ? { session_id: String(row.session_id), reason: String(row.reason) } : undefined;
    }
    rootStoppedReason(root) {
        if (!root)
            return null;
        if (root.expired)
            return "expired";
        if (root.withdrawn)
            return "withdrawn";
        if (root.failed)
            return "failed";
        return null;
    }
    effectiveDeadline(root, opExpiresAt) {
        return root?.lease_expires == null ? opExpiresAt : Math.min(opExpiresAt, root.lease_expires);
    }
    /** Compute fail-closed relative execution lease TTL anchored to last successful Gateway control poll and trusted clock (U2 + P0-1). */
    leaseTtlMs(expiresAt) {
        const clock = this.trustedTime();
        if (!clock.trusted)
            return null;
        const age = this.options.controlPollAgeMs();
        if (age === null || !Number.isFinite(age) || age < 0 || age >= this.leaseWindowMs)
            return null;
        const windowRemaining = Math.floor(this.leaseWindowMs - age);
        const authRemaining = Math.floor(expiresAt - clock.now);
        const ttl = Math.min(windowRemaining, authRemaining, MAX_CORDIS_TASK_LEASE_TTL_MS);
        return ttl > 0 ? ttl : null;
    }
    ownerKey(scope, taskId) {
        return taskHash([scope, taskId]);
    }
    async readSessionEvents(sessionId) {
        const liveSession = this.options.sessions?.()?.get(sessionId) ?? this.options.agents?.()?.get(sessionId)?.session;
        if (liveSession?.snapshotEvents) {
            return {
                events: liveSession.snapshotEvents(0),
                inheritedEventCount: liveSession.inheritedEventCount ?? 0,
            };
        }
        const persistence = this.options.sessionPersistence?.();
        if (persistence) {
            let handle;
            try {
                handle = await persistence.open(sessionId, "read");
                const slice = await handle.read(0);
                return { events: slice.events, inheritedEventCount: handle.inheritedEventCount ?? 0 };
            }
            catch {
                return null;
            }
            finally {
                await handle?.close().catch(() => undefined);
            }
        }
        // R2 N-4: real DSH 0.2.2-rc.4 `page()` is a backwards, message-aligned history read:
        // `{ address, throughSeq?, beforeSeq?, maxMessages? }` -> `{ cursor: number (inclusive cut), records, hasMore }`.
        // Pin `throughSeq` to the first page's cut, then walk older pages with `beforeSeq = oldest seq seen` until
        // `hasMore` is false, so the result is the contiguous prefix from seq 0 that `inspectCordisTaskEvents` requires.
        // R3 N3-5 / R4 N4-5: `page()` does not report the inherited prefix length; it is derived below from DSH's own
        // `session/end-seed { inherited: true }` cut marker. Subagent children are additionally rejected (their history
        // belongs to the durable parent address in DSH).
        if (this.options.sessionController.page && await this.pageSafeForOwnership(sessionId)) {
            try {
                const pages = [];
                let throughSeq;
                let beforeSeq;
                for (let pageIndex = 0; pageIndex < 1_000; pageIndex++) {
                    const res = await this.options.sessionController.page({
                        address: { kind: "session", sessionId },
                        maxMessages: 1000,
                        ...(throughSeq !== undefined ? { throughSeq } : {}),
                        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
                    }, AbortSignal.timeout(5_000));
                    if (!Array.isArray(res.records))
                        return null;
                    if (throughSeq === undefined) {
                        if (typeof res.cursor !== "number" || !Number.isSafeInteger(res.cursor) || res.cursor < -1)
                            return null;
                        throughSeq = res.cursor;
                    }
                    const pageEvents = res.records
                        .filter((r) => r?.type === "event" && Boolean(r.event))
                        .map(r => r.event);
                    if (res.hasMore !== true) {
                        pages.unshift(pageEvents);
                        const events = pages.flat();
                        // R4 N4-5: DSH marks a seeded (forked) child's inherited cut with `session/end-seed { inherited: true }`
                        // at seq == inheritedEventCount, and the final such marker identifies the cut (dsh-session Session ctor).
                        let inheritedEventCount = 0;
                        for (const ev of events) {
                            if (ev.type === "session/end-seed" && ev.data?.inherited === true) {
                                inheritedEventCount = ev.seq;
                            }
                        }
                        return { events, inheritedEventCount };
                    }
                    const oldest = pageEvents[0]?.seq;
                    // Fail closed on a page that cannot make backward progress.
                    if (typeof oldest !== "number" || !Number.isSafeInteger(oldest) || oldest <= 0
                        || (beforeSeq !== undefined && oldest >= beforeSeq))
                        return null;
                    pages.unshift(pageEvents);
                    beforeSeq = oldest;
                }
                return null;
            }
            catch {
                return null;
            }
        }
        return null;
    }
    /**
     * R3 N3-5 / R4 N4-5: the `page()` fallback is used only for sessions DSH lists as visible, not a subagent child
     * (`origin`) and not a legacy fork reporting `parentSessionId`. Ordinary DSH 0.2.2-rc.4 forks carry no
     * `parentSessionId`, so their inherited prefix is derived from the `session/end-seed { inherited: true }` marker in
     * `readSessionEvents` rather than from the summary. An unknown or missing summary fails closed.
     */
    async pageSafeForOwnership(sessionId) {
        if (!this.options.sessionController.list)
            return false;
        try {
            // Real DSH 0.2.2-rc.4 `list()` ignores its request and returns every visible SessionSummary in one value.
            const listed = await this.options.sessionController.list({}, AbortSignal.timeout(5_000));
            const item = listed?.items?.find(i => i?.sessionId === sessionId);
            // Legacy forks that report `parentSessionId` may predate the inherited cut marker: fail closed for them too.
            return item !== undefined && item.parentSessionId === undefined && item.origin === undefined;
        }
        catch {
            return false;
        }
    }
    async hasPersistedSession(sessionId) {
        if (this.options.sessions?.()?.get(sessionId) !== undefined)
            return true;
        const persistence = this.options.sessionPersistence?.();
        if (persistence) {
            let handle;
            try {
                handle = await persistence.open(sessionId, "read");
                return true;
            }
            catch {
                return false;
            }
            finally {
                await handle?.close().catch(() => undefined);
            }
        }
        return false;
    }
    async flushDurability(sessionId) {
        const sessions = this.options.sessions?.();
        const liveSession = sessions?.get(sessionId) ?? this.options.agents?.()?.get(sessionId)?.session;
        if (liveSession && sessions?.flush) {
            await sessions.flush(liveSession);
            return;
        }
        const persistence = this.options.sessionPersistence?.();
        if (persistence?.flush) {
            await persistence.flush();
        }
    }
    clearLease(sessionId) {
        const existing = this.leases.get(sessionId);
        if (!existing)
            return;
        clearTimeout(existing.timer);
        this.leases.delete(sessionId);
    }
    armLease(sessionId, ttlMs, expiresAt, accountId, nodeId, epoch) {
        if (this.closed)
            return;
        this.clearLease(sessionId);
        const deadlineMono = this.monoNow() + ttlMs;
        const timer = setTimeout(() => {
            void this.onLeaseExpired(sessionId).catch(error => {
                pushBounded(this.renewErrors, { at: this.diagnosticNow(), sessionId, error: error instanceof Error ? error.message : String(error) });
                this.options.onError?.("lease-expire", sessionId, error);
            });
        }, Math.max(1, Math.ceil(ttlMs)));
        timer.unref();
        this.leases.set(sessionId, { deadlineMono, expiresAt, epoch, accountId, nodeId, timer });
    }
    /** Persist completion/closure of a settled op and clear its active execution lease (P0-2). */
    markOpClosedIfOpen(sessionId, commandId) {
        if (!this.isDbOpen())
            return;
        transaction(this.db, () => {
            this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=? AND closed=0").run(commandId);
            const remainingOpen = this.db.prepare("SELECT 1 FROM cordis_task_ops WHERE session_id=? AND closed=0 LIMIT 1").get(sessionId);
            if (!remainingOpen) {
                this.db.prepare("UPDATE cordis_task_roots SET lease_expires=NULL WHERE session_id=?").run(sessionId);
            }
        });
    }
    /** Verified ledger handle of one persisted claim row, or undefined when the row is damaged. */
    claimHandle(row) {
        if (typeof row.claim !== "string" || row.digest !== sha256(row.claim))
            return undefined;
        try {
            const claim = JSON.parse(row.claim);
            return claim && typeof claim === "object" && claim.ownerRunId === row.request_id ? claim : undefined;
        }
        catch {
            return undefined;
        }
    }
    claimIntent(commandId) {
        if (!this.options.resourceClaims)
            return;
        const row = this.db.prepare("SELECT * FROM cordis_task_claim_intents WHERE command_id=?").get(commandId);
        if (!row)
            return;
        const intent = JSON.parse(String(row.body));
        need(intent.command.commandId === commandId && row.digest === taskHash([intent, row.stage]));
        return { intent, stage: row.stage, seq: Number(row.seq) };
    }
    // Winning this transition excludes the other path, including a concurrent recovery process.
    decideClaim(intent, stage) {
        const changed = this.db.prepare(`UPDATE cordis_task_claim_intents SET stage=?,digest=?
      WHERE command_id=? AND stage='pending' AND digest=?`)
            .run(stage, taskHash([intent, stage]), intent.command.commandId, taskHash([intent, "pending"]));
        need(changed.changes === 1);
    }
    refusal(command, requestId) {
        const saved = this.claimIntent(command.commandId);
        if (!saved || (saved.stage !== "busy" && saved.stage !== "unverified"))
            return;
        const { intent, seq, stage } = saved;
        need(taskHash(intent.command) === taskHash(command) && intent.requestId === requestId
            && !this.getOpByCommand(command.commandId));
        return taskRefusal(command, requestId, intent.sessionId, seq, stage);
    }
    acquireClaim(intent) {
        const claims = this.options.resourceClaims;
        const { command, requestId, sessionId, owner, intentId } = intent;
        transaction(this.db, () => {
            this.db.prepare(`INSERT INTO cordis_task_claim_intents(command_id,body,digest,stage) VALUES(?,?,?,'pending')`)
                .run(command.commandId, JSON.stringify(intent), taskHash([intent, "pending"]));
            this.db.prepare(`INSERT INTO cordis_task_claims(command_id,request_id,session_id,state,updated_at) VALUES(?,?,?,'acquiring',?)`)
                .run(command.commandId, requestId, sessionId, this.diagnosticNow());
        });
        let resources;
        try {
            resources = claims.resourcesFor(structuredClone(command), { hostId: command.hostId, workspaceId: intent.workspace, sessionId });
        }
        catch {
            resources = null;
        }
        transaction(this.db, () => {
            // Recovery may have fenced this intent while the inventory was being collected.
            if (this.claimIntent(command.commandId)?.stage !== "pending") {
                need(this.refusal(command, requestId));
                return;
            }
            // If a ledger call throws after commit, retain pending so recovery can match its handle.
            const result = Array.isArray(resources) && resources.length
                ? claims.ledger.acquire({ owner, taskId: command.taskId, ownerRunId: requestId, intentId, resources: structuredClone(resources) })
                : { state: "paused", reason: "inventory" };
            if (result.state !== "acquired") {
                this.decideClaim(intent, result.state === "waiting" ? "busy" : "unverified");
                need(this.db.prepare("UPDATE cordis_task_claims SET state='refused',reason=?,updated_at=? WHERE command_id=? AND state='acquiring'")
                    .run(JSON.stringify(result), this.diagnosticNow(), command.commandId).changes === 1);
                return;
            }
            const body = JSON.stringify(result.claim);
            need(result.claim.claimId.startsWith(`${intentId}.`) && result.claim.ownerRunId === requestId && result.claim.owner === owner
                && result.claim.taskId === command.taskId);
            need(this.db.prepare("UPDATE cordis_task_claims SET state='held',claim=?,digest=?,updated_at=? WHERE command_id=? AND state='acquiring'")
                .run(body, sha256(body), this.diagnosticNow(), command.commandId).changes === 1);
        });
        return this.refusal(command, requestId);
    }
    // No operation may start without atomically changing pending to started alongside the op row.
    // Old claims without a matching intent, and ambiguous or damaged handles, remain fenced.
    reconcileAcquiringClaims() {
        const claims = this.options.resourceClaims;
        if (!claims || !this.isDbOpen())
            return;
        const rows = this.db.prepare(`SELECT c.command_id FROM cordis_task_claims c JOIN cordis_task_claim_intents i USING(command_id)
      WHERE i.stage='pending' AND c.state IN ('acquiring','held')`).all();
        for (const { command_id } of rows) {
            transaction(this.db, () => {
                const id = String(command_id);
                const row = this.db.prepare("SELECT * FROM cordis_task_claims WHERE command_id=?").get(id);
                if (!row || (row.state !== "held" && row.state !== "acquiring"))
                    return;
                const saved = this.claimIntent(id);
                if (!saved || saved.stage !== "pending" || this.getOpByCommand(id))
                    return;
                const { intent } = saved;
                need(intent.requestId === row.request_id && intent.sessionId === row.session_id
                    && this.journal.status(intent.command)?.phase === "unknown");
                const claim = claims.ledger.active().find(c => c.claimId.startsWith(`${intent.intentId}.`));
                if (claim) {
                    need(claim.ownerRunId === intent.requestId && claim.owner === intent.owner && claim.taskId === intent.command.taskId);
                    const body = JSON.stringify(claim);
                    if (row.state === "held")
                        need(row.claim === body && row.digest === sha256(body));
                    this.db.prepare("UPDATE cordis_task_claims SET state='held',claim=?,digest=?,releasable=1,updated_at=? WHERE command_id=?")
                        .run(body, sha256(body), this.diagnosticNow(), id);
                }
                else {
                    need(row.state === "acquiring");
                    this.db.prepare("UPDATE cordis_task_claims SET state='refused',reason=?,updated_at=? WHERE command_id=?")
                        .run(JSON.stringify({ state: "paused", reason: "storage" }), this.diagnosticNow(), id);
                }
                this.decideClaim(intent, "unverified");
            });
        }
    }
    /** Record that the original run of one command (or every Bot run of a stopped session) is proven finished. */
    markClaimsReleasable(sessionId, commandId) {
        if (!this.options.resourceClaims || !this.isDbOpen())
            return;
        transaction(this.db, () => {
            if (commandId === undefined) {
                this.db.prepare("UPDATE cordis_task_claims SET releasable=1, updated_at=? WHERE session_id=? AND state='held' AND releasable=0")
                    .run(this.diagnosticNow(), sessionId);
            }
            else {
                this.db.prepare("UPDATE cordis_task_claims SET releasable=1, updated_at=? WHERE command_id=? AND session_id=? AND state='held' AND releasable=0")
                    .run(this.diagnosticNow(), commandId, sessionId);
            }
        });
    }
    /**
     * Try to release releasable claims. The ledger still requires the trusted probe to report the exact run `stopped`
     * (and every other gate idle); otherwise the claim stays held and the blocked reason is recorded for a later retry.
     */
    releaseClaims(sessionId) {
        const claims = this.options.resourceClaims;
        if (!claims || !this.isDbOpen())
            return;
        const rows = (sessionId === undefined
            ? this.db.prepare("SELECT * FROM cordis_task_claims WHERE state='held' AND releasable=1 ORDER BY rowid").all()
            : this.db.prepare("SELECT * FROM cordis_task_claims WHERE state='held' AND releasable=1 AND session_id=? ORDER BY rowid").all(sessionId));
        for (const row of rows) {
            const handle = this.claimHandle(row);
            let result = { state: "paused", reason: "identity" };
            if (handle) {
                try {
                    const saved = this.claimIntent(String(row.command_id));
                    if (saved) {
                        const { intent, stage } = saved;
                        need(stage !== "pending" && handle.claimId.startsWith(`${intent.intentId}.`) && intent.owner === handle.owner
                            && intent.command.taskId === handle.taskId && intent.requestId === handle.ownerRunId && intent.sessionId === row.session_id);
                    }
                    result = claims.ledger.release(structuredClone(handle), !saved ? undefined
                        : saved.stage === "started" ? "terminal" : "neverStarted");
                }
                catch {
                    result = { state: "paused", reason: "storage" };
                }
                if (result.state !== "released" && result.reason === "identity") {
                    // The ledger deletes a claim only on release, so a verified ledger without it means an earlier release
                    // committed before this row was updated. An unreadable ledger keeps the row held.
                    try {
                        if (!claims.ledger.active().some(c => c.claimId === handle.claimId))
                            result = { state: "released" };
                    }
                    catch {
                        // Keep held.
                    }
                }
            }
            if (!this.isDbOpen())
                return;
            transaction(this.db, () => {
                if (result.state === "released") {
                    this.db.prepare("UPDATE cordis_task_claims SET state='released', reason=NULL, updated_at=? WHERE command_id=? AND state='held'")
                        .run(this.diagnosticNow(), String(row.command_id));
                }
                else {
                    this.db.prepare("UPDATE cordis_task_claims SET reason=?, updated_at=? WHERE command_id=? AND state='held'")
                        .run(JSON.stringify(result), this.diagnosticNow(), String(row.command_id));
                }
            });
        }
    }
    /** A terminal trace was observed for this exact command. */
    claimSettled(sessionId, commandId) {
        if (!this.options.resourceClaims)
            return;
        try {
            this.markClaimsReleasable(sessionId, commandId);
            this.releaseClaims(sessionId);
        }
        catch (error) {
            // The claim stays held; settleClaims retries.
            this.options.onError?.("claim-release", sessionId, error);
        }
    }
    /** A stop of this tombstoned or stopped session completed. */
    claimStopConfirmed(sessionId) {
        if (!this.options.resourceClaims || !this.isDbOpen())
            return;
        try {
            if (!this.getTombstone(sessionId) && !this.rootStoppedReason(this.getRoot(sessionId)))
                return;
            this.markClaimsReleasable(sessionId);
            this.releaseClaims(sessionId);
        }
        catch (error) {
            this.options.onError?.("claim-release", sessionId, error);
        }
    }
    /**
     * Periodic claim retry: resolve crash leftovers, run the stop path once more for held claims of stopped sessions,
     * then retry every releasable claim. Never releases on its own; the probe decides.
     */
    async settleClaims() {
        if (!this.options.resourceClaims || !this.isDbOpen())
            return;
        try {
            this.reconcileAcquiringClaims();
            // A crash may separate op closure from recording the release permission. Re-read the
            // original trace instead of treating a bare closed bit as proof of termination.
            const closed = this.db.prepare(`SELECT o.* FROM cordis_task_ops o JOIN cordis_task_claims c
        USING(command_id,request_id,session_id) WHERE c.state='held' AND c.releasable=0 AND o.closed=1`).all();
            for (const op of closed) {
                const snap = await this.readSessionEvents(op.session_id);
                if (!this.isDbOpen())
                    return;
                if (snap && TERMINAL_PHASES.has(inspectCordisTaskEvents(snap.events, op.request_id, op.text_digest, snap.inheritedEventCount).status)) {
                    this.markClaimsReleasable(op.session_id, op.command_id);
                }
            }
            const stopped = this.db.prepare(`SELECT DISTINCT c.session_id FROM cordis_task_claims c LEFT JOIN cordis_task_roots r ON r.session_id=c.session_id
         WHERE c.state='held' AND c.releasable=0 AND (
           EXISTS(SELECT 1 FROM cordis_task_tombstones t WHERE t.session_id=c.session_id)
           OR r.withdrawn=1 OR r.expired=1 OR r.failed=1)`).all();
            for (const { session_id: sessionId } of stopped) {
                await this.withSessionLock(sessionId, async () => {
                    if (!this.isDbOpen())
                        return;
                    if (await this.stopLiveSession(sessionId) !== "undelivered")
                        this.claimStopConfirmed(sessionId);
                }).catch(error => this.options.onError?.("claim-stop", sessionId, error));
            }
            this.releaseClaims();
        }
        catch (error) {
            this.options.onError?.("claim-release", null, error);
        }
    }
    /**
     * Check whether a tracked session is currently idle (all recorded ops are terminal and no live agent work).
     * P1-4 & P0-2 invariant: idle completed multi-turn sessions must never be expired by background renewal or restart.
     */
    async isSessionIdle(sessionId) {
        if (this.inFlightSubmits.has(sessionId) || !this.isDbOpen())
            return false;
        const agent = this.options.agents?.()?.get(sessionId);
        const ops = this.db.prepare("SELECT * FROM cordis_task_ops WHERE session_id=? ORDER BY rowid DESC").all(sessionId);
        if (!ops.length)
            return true;
        const opReqIds = new Set(ops.map(o => o.request_id));
        if (agent) {
            const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep];
            if (pending.some(m => m?.source?.rpcId && opReqIds.has(m.source.rpcId)))
                return false;
        }
        // R4 N4-1: decide from the latest Bot op, never from `agent.status`. A running agent may be executing a turn the
        // owner started after the Bot turn ended; that must not keep the Bot lease alive or be cancelled as Bot work.
        const latest = ops[0];
        if (latest.closed === 1)
            return true;
        const journalPhase = this.db.prepare("SELECT json_extract(receipt,'$.phase') AS phase FROM task_commands WHERE command_id=?").get(latest.command_id)?.phase;
        if (journalPhase && TERMINAL_PHASES.has(journalPhase)) {
            this.markOpClosedIfOpen(sessionId, latest.command_id);
            this.claimSettled(sessionId, latest.command_id);
            return true;
        }
        const snapshot = await this.readSessionEvents(sessionId);
        if (!snapshot)
            return false;
        const trace = inspectCordisTaskEvents(snapshot.events, latest.request_id, latest.text_digest, snapshot.inheritedEventCount);
        if (TERMINAL_PHASES.has(trace.status)) {
            this.markOpClosedIfOpen(sessionId, latest.command_id);
            this.claimSettled(sessionId, latest.command_id);
            return true;
        }
        return false;
    }
    /**
     * Synchronously abort any in-flight `prompt()` and persist the durable tombstone/withdrawn mark
     * WITHOUT waiting for `withSessionLock` (P1-2: eliminates 20 s abort lag & head-of-line blocking).
     */
    markTerminatedImmediate(sessionId, accountId, nodeId, reason) {
        this.clearLease(sessionId);
        const inFlight = this.inFlightSubmits.get(sessionId);
        if (inFlight)
            inFlight.abort(new BridgeError("permission/denied"));
        if (!this.isDbOpen())
            return;
        transaction(this.db, () => {
            this.db.prepare("INSERT INTO cordis_task_tombstones(session_id,account_id,node_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING").run(sessionId, accountId, nodeId, reason, this.diagnosticNow());
            if (reason === "expired") {
                this.db.prepare("UPDATE cordis_task_roots SET expired=1, withdrawn=1, lease_expires=NULL, interrupted=coalesce(interrupted,'expired') WHERE session_id=?").run(sessionId);
            }
            else {
                this.db.prepare("UPDATE cordis_task_roots SET withdrawn=1, lease_expires=NULL, interrupted=coalesce(interrupted,'withdrawn') WHERE session_id=?").run(sessionId);
            }
        });
    }
    leaseEntryExpired(entry) {
        const clock = this.trustedTime();
        return this.monoNow() >= entry.deadlineMono || (clock.trusted && clock.now >= entry.expiresAt);
    }
    async onLeaseExpired(sessionId) {
        if (this.closed)
            return;
        const entry = this.leases.get(sessionId);
        if (!entry)
            return;
        if (!this.leaseEntryExpired(entry)) {
            const clock = this.trustedTime();
            const rem = clock.trusted
                ? Math.min(entry.deadlineMono - this.monoNow(), entry.expiresAt - clock.now)
                : entry.deadlineMono - this.monoNow();
            if (rem > 0) {
                this.armLease(sessionId, rem, entry.expiresAt, entry.accountId, entry.nodeId, entry.epoch);
                return;
            }
        }
        // P1-2: if a prompt() is currently hung in-flight while the lease expired, abort & tombstone immediately before locking!
        if (this.inFlightSubmits.has(sessionId)) {
            this.markTerminatedImmediate(sessionId, entry.accountId, entry.nodeId, "expired");
        }
        await this.withSessionLock(sessionId, async () => {
            if (this.closed)
                return;
            if (!this.getTombstone(sessionId)) {
                // R2 N-3: renewLeases may have re-armed (or cleared) this lease while we waited for the lock.
                if (this.leases.get(sessionId) !== entry || !this.leaseEntryExpired(entry))
                    return;
                if (await this.isSessionIdle(sessionId)) {
                    this.clearLease(sessionId);
                    return;
                }
            }
            await this.terminateSessionUnlocked(sessionId, entry.accountId, entry.nodeId, "expired");
        });
    }
    /** The grant epoch this session was authorized under (root first, then binding). */
    expectedEpoch(sessionId) {
        const root = this.getRoot(sessionId);
        if (root)
            return { accountId: root.account_id, nodeId: root.node_id, epoch: root.grant_epoch };
        const binding = this.getBindingBySession(sessionId);
        return binding ? { accountId: binding.account_id, nodeId: binding.node_id, epoch: binding.grant_epoch } : undefined;
    }
    /**
     * Tombstone a root in SQLite and cancel any live DSH Agent / pending inbox items.
     * Safe to invoke both before delivery (pre-delivery tombstone) and during an active turn.
     */
    async terminateSessionUnlocked(sessionId, accountId, nodeId, reason) {
        this.markTerminatedImmediate(sessionId, accountId, nodeId, reason);
        try {
            const outcome = await this.stopLiveSession(sessionId);
            this.pendingWithdrawals.delete(sessionId);
            if (outcome !== "undelivered")
                this.claimStopConfirmed(sessionId);
            return outcome;
        }
        catch (error) {
            this.pendingWithdrawals.add(sessionId);
            throw error;
        }
    }
    /**
     * N5-3: true unless every open Bot op is terminal or still queued in the session log. Missing or corrupted traces and
     * an unreadable log count as running, so a Bot turn is never left running (fail-closed toward stopping Bot work).
     */
    async latestBotTurnRunning(sessionId) {
        if (!this.isDbOpen())
            return true;
        const open = this.db.prepare("SELECT * FROM cordis_task_ops WHERE session_id=? AND closed=0 ORDER BY rowid DESC").all(sessionId)
            .filter(op => {
            const phase = this.db.prepare("SELECT json_extract(receipt,'$.phase') AS phase FROM task_commands WHERE command_id=?").get(op.command_id)?.phase;
            return !(phase && TERMINAL_PHASES.has(phase));
        });
        if (!open.length)
            return false;
        const snapshot = await this.readSessionEvents(sessionId);
        if (!snapshot)
            return true;
        // Only a terminal or still-queued trace proves the Bot is not running. A missing trace with no matched message and
        // no in-flight submit means the Bot input never reached the live log (for example a failed prompt), so it is not
        // running either. Any other missing or corrupted evidence counts as running.
        const submitting = this.inFlightSubmits.has(sessionId);
        const live = !!(this.options.sessions?.()?.get(sessionId)?.snapshotEvents ?? this.options.agents?.()?.get(sessionId)?.session?.snapshotEvents);
        return open.some(op => {
            const trace = inspectCordisTaskEvents(snapshot.events, op.request_id, op.text_digest, snapshot.inheritedEventCount);
            if (TERMINAL_PHASES.has(trace.status) || trace.status === "queued")
                return false;
            if (trace.status === "missing" && trace.messageId === undefined && !submitting && live)
                return false;
            return true;
        });
    }
    /** T4: remember that a managed root needed a stop that was not sent. Reported once per change of the open set. */
    recordStopUndelivered(sessionId) {
        const dbOpen = this.isDbOpen();
        const open = dbOpen
            ? this.db.prepare("SELECT command_id FROM cordis_task_ops WHERE session_id=? AND closed=0 ORDER BY rowid").all(sessionId)
                .map(row => row.command_id)
            : [];
        const cause = (dbOpen ? this.getTombstone(sessionId)?.reason ?? this.rootStoppedReason(this.getRoot(sessionId)) : null) ?? "unknown";
        const at = this.diagnosticNow();
        const prior = this.stopUndelivered.get(sessionId);
        const record = prior
            ? { ...prior, commandIds: open, cause, attempts: prior.attempts + 1, lastAt: at }
            : { sessionId, commandIds: open, cause, attempts: 1, firstAt: at, lastAt: at };
        this.stopUndelivered.set(sessionId, record);
        if (!prior || prior.cause !== cause || !isDeepStrictEqual(prior.commandIds, open)) {
            this.options.onError?.("stop-undelivered", sessionId, new BridgeError("operation/unknown"));
        }
    }
    async stopLiveSession(sessionId) {
        const ops = this.isDbOpen()
            ? this.db.prepare("SELECT request_id FROM cordis_task_ops WHERE session_id=?").all(sessionId)
            : [];
        const trackedReqIds = new Set(ops.map(r => r.request_id));
        // P1-1: When `options.agents` is supplied (all real DSH hosts), only cancel if a live in-process Agent exists;
        // cold/unattached sessions have no live driver and must NOT invoke `sessionController.cancel` (which throws `session/not-found`).
        if (this.options.agents !== undefined) {
            const registry = this.options.agents();
            if (registry) {
                const agent = registry.get(sessionId);
                if (!agent) {
                    this.stopUndelivered.delete(sessionId);
                    return "idle";
                }
                for (const msg of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
                    if (msg?.source?.rpcId && trackedReqIds.has(msg.source.rpcId)) {
                        agent.inbox.remove(msg.id);
                    }
                }
                // R2 N-8: only the Bot-tracked inbox items were removed above; keep the owner's own queued prompts.
                // Real DSH `Agent.cancel` aborts the active phase regardless of `keepInbox`, so cancel only when that phase is
                // the Bot's own turn (N5-3). The owner's running turn is never aborted to stop queued Bot input.
                // N5-3: decide only after the Bot inputs are gone, so one taken out by DSH meanwhile is seen as running.
                const botTurnRunning = await this.latestBotTurnRunning(sessionId);
                if (!botTurnRunning) {
                    await this.flushDurability(sessionId);
                    this.stopUndelivered.delete(sessionId);
                    return "idle";
                }
                // T4: `Agent.cancel` and `SessionController.cancel` abort whatever turn is active when they run, and rc.4 has
                // no stop bound to one exact turn. For a managed root the Bot turn may already have ended and been followed by
                // the owner's own turn or by later work, so never send either. Keep the root frozen and the claim held, and
                // record that the stop was not delivered. The claim becomes releasable only once the original trace ends.
                if (this.options.resourceClaims) {
                    this.recordStopUndelivered(sessionId);
                    return "undelivered";
                }
                // A direct turn can start while the previous log read is suspended. Do not yield
                // between checking the exact live turn and cancelling the driver.
                need(this.isDbOpen() && this.options.agents()?.get(sessionId) === agent);
                const live = agent.session ?? this.options.sessions?.()?.get(sessionId);
                const events = live?.snapshotEvents?.(0);
                if (events) {
                    const open = this.db.prepare("SELECT * FROM cordis_task_ops WHERE session_id=? AND closed=0").all(sessionId);
                    const traces = open.map(op => inspectCordisTaskEvents(events, op.request_id, op.text_digest, live?.inheritedEventCount ?? 0));
                    if (!traces.some(trace => trace.status === "running" && trace.openTurn != null && String(trace.openTurn) === trace.turnId)) {
                        need(traces.every(trace => TERMINAL_PHASES.has(trace.status)));
                        await this.flushDurability(sessionId);
                        return "idle";
                    }
                }
                agent.cancel({ kind: "user" }, { keepInbox: true });
                if (typeof agent.whenIdle === "function") {
                    let drainTimer;
                    try {
                        await Promise.race([
                            agent.whenIdle().catch(() => undefined),
                            new Promise(resolve => {
                                drainTimer = setTimeout(resolve, CANCEL_IDLE_DRAIN_MS);
                                drainTimer.unref();
                            }),
                        ]);
                    }
                    finally {
                        clearTimeout(drainTimer);
                    }
                }
                await this.flushDurability(sessionId);
                return "cancelled";
            }
        }
        need(!this.options.resourceClaims);
        if (this.options.sessionController.cancel) {
            try {
                await this.options.sessionController.cancel({ sessionId });
            }
            catch (error) {
                if (!isSessionNotFoundError(error))
                    throw error;
            }
            return "cancelled";
        }
        return "idle";
    }
    /**
     * R11: while recovery is deferred by a fence, a Bot turn that survived a Bridge restart in the same DSH process would
     * otherwise run without any execution lease. Arm a lease for every live, unstopped root that still has an open Bot op
     * and no lease: what is left of the persisted lease when time is trusted, else one full monotonic window. It never
     * extends an existing lease; on expiry the normal idle check decides. A Bridge that stops and never restarts leaves
     * such a turn unbounded, as in R9.
     */
    armDeferredLeases() {
        if (this.closed || !this.isDbOpen())
            return;
        const registry = this.options.agents?.();
        const sessions = this.options.sessions?.();
        const rows = this.db.prepare(`SELECT r.session_id, r.account_id, r.node_id, r.grant_epoch, r.lease_expires, max(o.expires_at) AS expires_at FROM cordis_task_roots r
       JOIN cordis_task_ops o ON o.session_id=r.session_id AND o.closed=0
       LEFT JOIN cordis_task_tombstones t ON t.session_id=r.session_id
       WHERE r.withdrawn=0 AND r.expired=0 AND r.failed=0 AND t.session_id IS NULL GROUP BY r.session_id`).all();
        const clock = this.trustedTime();
        for (const row of rows) {
            if (this.leases.has(row.session_id))
                continue;
            // Only a session that is live in this DSH process can still be running. A cold root left by a crash is not
            // touched here; recovery closes it natively once authority is back.
            const live = registry ? registry.get(row.session_id) !== undefined : sessions?.get(row.session_id) !== undefined;
            if (!live)
                continue;
            // With trusted time, keep what is left of the persisted lease; an already elapsed lease ends at once.
            let ttl = this.leaseWindowMs;
            if (clock.trusted && typeof row.lease_expires === "number")
                ttl = Math.min(ttl, Math.max(1, row.lease_expires - clock.now));
            this.armLease(row.session_id, ttl, row.expires_at, row.account_id, row.node_id, row.grant_epoch);
        }
    }
    /**
     * Startup crash recovery (U1 + P0-05 + V-2 per-root isolation + V-8 revoked/expired never write logs).
     * Must succeed under valid authority and trusted time before accepting `/mobile/bot-v2` requests (P0-1).
     */
    async recover() {
        if (this.closed || !this.isDbOpen())
            return [];
        if (this.recovering)
            return [];
        // P5: match claim intents a crash left behind. This never releases a claim.
        try {
            this.reconcileAcquiringClaims();
        }
        catch (error) {
            this.options.onError?.("claim-recover", null, error);
        }
        // P0-1: Never run cold-root grant/expiry decisions while authority is unloaded/halted or trusted time is unavailable.
        // Deferring leaves `this.recovered === false` (fail-closed on `/mobile/bot-v2`) without mass-tombstoning healthy roots.
        if (!this.isAuthorityReady() || !this.trustedTime().trusted) {
            this.armDeferredLeases();
            return [];
        }
        this.recovering = true;
        const report = [];
        let incompleteAuthority = false;
        try {
            const roots = this.db.prepare("SELECT session_id FROM cordis_task_roots ORDER BY session_id").all();
            for (const { session_id: sessionId } of roots) {
                if (!this.isDbOpen())
                    break;
                this.unrecoveredRoots.delete(sessionId);
                const entry = await this.withSessionLock(sessionId, async () => {
                    try {
                        if (!this.isDbOpen())
                            return undefined;
                        let root = this.getRoot(sessionId);
                        if (!root || root.instance === this.instance)
                            return undefined;
                        const clock = this.trustedTime();
                        if (!clock.trusted || !this.isAuthorityReady()) {
                            incompleteAuthority = true;
                            return { sessionId, closed: false, reason: "authority-unready" };
                        }
                        // R2 N-1: a temporarily fenced grant (e.g. a pending restriction) defers this root; it is never tombstoned.
                        const grantMatch = this.grantMatch(root.account_id, root.node_id, root.grant_epoch);
                        if (grantMatch === "unavailable") {
                            incompleteAuthority = true;
                            return { sessionId, closed: false, reason: "authority-unready" };
                        }
                        const grantChanged = grantMatch === "changed";
                        const latestOp = this.db.prepare("SELECT * FROM cordis_task_ops WHERE session_id=? ORDER BY rowid DESC LIMIT 1").get(sessionId);
                        // Live in-process agent (e.g. plugin reload without DSH exit): never open persistence for write.
                        const liveAgent = this.options.agents?.()?.get(sessionId);
                        if (liveAgent) {
                            const tomb = this.getTombstone(sessionId);
                            const stopped = this.rootStoppedReason(root) ?? tomb?.reason ?? (grantChanged ? "withdrawn" : null);
                            if (stopped) {
                                await this.terminateSessionUnlocked(sessionId, root.account_id, root.node_id, stopped === "expired" ? "expired" : "withdrawn");
                                return { sessionId, commandId: latestOp?.command_id, closed: false, reason: stopped };
                            }
                            if (latestOp && !latestOp.closed && !(await this.isSessionIdle(sessionId))) {
                                const ttl = this.leaseTtlMs(latestOp.expires_at);
                                if (ttl === null) {
                                    await this.terminateSessionUnlocked(sessionId, root.account_id, root.node_id, "expired");
                                    return { sessionId, commandId: latestOp.command_id, closed: false, reason: "expired" };
                                }
                                if (!this.isDbOpen())
                                    return undefined;
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=? WHERE session_id=?")
                                        .run(this.instance, clock.now + ttl, sessionId);
                                });
                                this.armLease(sessionId, ttl, latestOp.expires_at, root.account_id, root.node_id, root.grant_epoch);
                            }
                            else if (this.isDbOpen()) {
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=NULL WHERE session_id=?").run(this.instance, sessionId);
                                });
                            }
                            return undefined;
                        }
                        if (!latestOp || latestOp.closed === 1) {
                            if (grantChanged && !this.rootStoppedReason(root)) {
                                await this.terminateSessionUnlocked(sessionId, root.account_id, root.node_id, "withdrawn");
                            }
                            else if (!this.rootStoppedReason(root) && this.isDbOpen()) {
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=NULL WHERE session_id=?").run(this.instance, sessionId);
                                });
                            }
                            return undefined;
                        }
                        // P0-2 + R2 N-2: before judging a stale 35 s `lease_expires` or an elapsed `op.expires_at` on a cold root
                        // with `closed = 0`, inspect the session log read-only. A turn that already reached `completed` is closed in
                        // SQLite only (zero log writes, preserving V-8), so Turn N+1 with fresh authorization stays resumable.
                        const preTomb = this.getTombstone(sessionId);
                        if (!this.rootStoppedReason(root) && !preTomb && !grantChanged) {
                            const roSnap = await this.readSessionEvents(sessionId);
                            if (roSnap) {
                                const roTrace = inspectCordisTaskEvents(roSnap.events, latestOp.request_id, latestOp.text_digest, roSnap.inheritedEventCount);
                                if (roTrace.status === "completed") {
                                    if (!this.isDbOpen())
                                        return undefined;
                                    transaction(this.db, () => {
                                        this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestOp.command_id);
                                        this.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=NULL WHERE session_id=?").run(this.instance, sessionId);
                                    });
                                    return undefined;
                                }
                            }
                        }
                        // Cold root with an unclosed command: check withdrawn/expired/revoked BEFORE opening persistence for write.
                        const tomb = this.getTombstone(sessionId);
                        if (grantChanged && !root.withdrawn) {
                            transaction(this.db, () => {
                                this.db.prepare("UPDATE cordis_task_roots SET withdrawn=1, lease_expires=NULL, interrupted=coalesce(interrupted,'withdrawn') WHERE session_id=?").run(sessionId);
                                this.db.prepare("INSERT INTO cordis_task_tombstones(session_id,account_id,node_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING")
                                    .run(sessionId, root.account_id, root.node_id, "withdrawn", clock.now);
                            });
                        }
                        else if (!this.rootStoppedReason(root) && !(clock.now < this.effectiveDeadline(root, latestOp.expires_at))) {
                            transaction(this.db, () => {
                                this.db.prepare("UPDATE cordis_task_roots SET expired=1, withdrawn=1, lease_expires=NULL, interrupted=coalesce(interrupted,'expired') WHERE session_id=?").run(sessionId);
                                this.db.prepare("INSERT INTO cordis_task_tombstones(session_id,account_id,node_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING")
                                    .run(sessionId, root.account_id, root.node_id, "expired", clock.now);
                            });
                        }
                        root = this.getRoot(sessionId);
                        const stopReason = this.rootStoppedReason(root) ?? tomb?.reason ?? null;
                        if (stopReason) {
                            transaction(this.db, () => {
                                this.db.prepare("UPDATE cordis_task_roots SET interrupted=coalesce(interrupted,?) WHERE session_id=?").run(stopReason, sessionId);
                            });
                            return { sessionId, commandId: latestOp.command_id, closed: false, reason: stopReason };
                        }
                        const persistence = this.options.sessionPersistence?.();
                        if (!persistence) {
                            this.unrecoveredRoots.add(sessionId);
                            return { sessionId, commandId: latestOp.command_id, closed: false, reason: "no-persistence" };
                        }
                        let handle;
                        try {
                            handle = await persistence.open(sessionId, "write");
                        }
                        catch (error) {
                            if (isAlreadyOwnedError(error)) {
                                this.unrecoveredRoots.add(sessionId);
                                return { sessionId, commandId: latestOp.command_id, closed: false, reason: "already-owned" };
                            }
                            throw error;
                        }
                        try {
                            const { events } = await handle.read(0);
                            if (!this.isDbOpen())
                                return undefined;
                            const inherited = handle.inheritedEventCount ?? 0;
                            const trace = inspectCordisTaskEvents(events, latestOp.request_id, latestOp.text_digest, inherited);
                            if (trace.status === "corrupted") {
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_roots SET failed=1, lease_expires=NULL, interrupted='mismatch' WHERE session_id=?").run(sessionId);
                                    this.db.prepare("INSERT INTO cordis_task_tombstones(session_id,account_id,node_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING")
                                        .run(sessionId, root.account_id, root.node_id, "recover-error", clock.now);
                                });
                                return { sessionId, commandId: latestOp.command_id, closed: false, reason: "mismatch" };
                            }
                            if (TERMINAL_PHASES.has(trace.status)) {
                                const priorClosure = latestOp.closure ? JSON.parse(latestOp.closure) : null;
                                if (priorClosure && priorClosure.length > 0 && isDeepStrictEqual(events.slice(-priorClosure.length), priorClosure)) {
                                    transaction(this.db, () => {
                                        this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestOp.command_id);
                                        this.db.prepare("UPDATE cordis_task_roots SET lease_expires=NULL, interrupted=coalesce(interrupted,'crash-closed') WHERE session_id=?").run(sessionId);
                                    });
                                    const phase = trace.status === "cancelled" ? "cancelled" : "failed";
                                    return {
                                        sessionId,
                                        commandId: latestOp.command_id,
                                        closed: true,
                                        phase,
                                        ...(trace.turnId ? { turnId: trace.turnId } : {}),
                                        sourceSeq: trace.sourceSeq,
                                    };
                                }
                                if (trace.status === "completed") {
                                    transaction(this.db, () => {
                                        this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestOp.command_id);
                                        this.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=NULL WHERE session_id=?").run(this.instance, sessionId);
                                    });
                                    return undefined;
                                }
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestOp.command_id);
                                    this.db.prepare("UPDATE cordis_task_roots SET lease_expires=NULL WHERE session_id=?").run(sessionId);
                                });
                                return undefined;
                            }
                            if (trace.status === "missing") {
                                return { sessionId, commandId: latestOp.command_id, closed: false, reason: "missing" };
                            }
                            // Build deterministic native closer plan for `running` (P0-05) or `queued` (U1).
                            let plan = null;
                            let finalPhase;
                            let finalTurnId;
                            if (trace.status === "running") {
                                const closers = buildInterruptedTurnClosers(events);
                                const end = closers.at(-1);
                                if (end?.type === "turn/end" && String(end.data.turn) === trace.turnId && end.data.reason?.kind === "interrupted") {
                                    plan = closers;
                                    finalPhase = "failed";
                                    finalTurnId = trace.turnId;
                                }
                                else {
                                    return { sessionId, commandId: latestOp.command_id, closed: false, reason: "unsupported" };
                                }
                            }
                            else {
                                const closers = buildCanceledInboxClosers(events, latestOp.request_id, latestOp.text_digest, inherited);
                                if (!closers) {
                                    return { sessionId, commandId: latestOp.command_id, closed: false, reason: "unsupported" };
                                }
                                plan = closers;
                                finalPhase = "cancelled";
                                finalTurnId = undefined;
                            }
                            const usable = () => {
                                if (!this.isDbOpen())
                                    return "closed";
                                const nowSample = this.trustedTime();
                                // R2 N-1: a temporary fence defers (never writes a closer and never tombstones).
                                if (!nowSample.trusted || !this.isAuthorityReady())
                                    return "deferred";
                                const cur = this.getRoot(sessionId);
                                const curTomb = this.getTombstone(sessionId);
                                if (curTomb)
                                    return curTomb.reason;
                                const stopped = this.rootStoppedReason(cur);
                                if (stopped)
                                    return stopped;
                                const match = this.grantMatch(root.account_id, root.node_id, root.grant_epoch);
                                if (match === "unavailable")
                                    return "deferred";
                                if (match === "changed")
                                    return "withdrawn";
                                if (!(nowSample.now < this.effectiveDeadline(cur, latestOp.expires_at)))
                                    return "expired";
                                return null;
                            };
                            const priorPlan = latestOp.closure ? JSON.parse(latestOp.closure) : null;
                            if (priorPlan && !isDeepStrictEqual(priorPlan, plan)) {
                                return { sessionId, commandId: latestOp.command_id, closed: false, reason: "mismatch" };
                            }
                            if (!priorPlan) {
                                const halted = usable();
                                if (halted) {
                                    if (halted === "deferred") {
                                        incompleteAuthority = true;
                                        return { sessionId, commandId: latestOp.command_id, closed: false, reason: "authority-unready" };
                                    }
                                    if (halted !== "closed") {
                                        await this.terminateSessionUnlocked(sessionId, root.account_id, root.node_id, halted === "expired" ? "expired" : "withdrawn");
                                    }
                                    return { sessionId, commandId: latestOp.command_id, closed: false, reason: halted };
                                }
                                transaction(this.db, () => {
                                    const res = this.db.prepare("UPDATE cordis_task_ops SET closure=? WHERE command_id=? AND closed=0 AND closure IS NULL")
                                        .run(JSON.stringify(plan), latestOp.command_id);
                                    if (res.changes !== 1)
                                        throw new Error("failed to persist recovery intent");
                                });
                                await this.options.onRecoverStep?.("recover.intent", sessionId);
                            }
                            // V-8: recheck authorization, trusted clock & expiry after persisting intent and before touching the physical log.
                            const haltedAfterIntent = usable();
                            if (haltedAfterIntent) {
                                if (haltedAfterIntent === "deferred") {
                                    // The persisted intent is idempotent: the next recovery pass re-validates and appends it.
                                    incompleteAuthority = true;
                                    return { sessionId, commandId: latestOp.command_id, closed: false, reason: "authority-unready" };
                                }
                                if (haltedAfterIntent !== "closed") {
                                    await this.terminateSessionUnlocked(sessionId, root.account_id, root.node_id, haltedAfterIntent === "expired" ? "expired" : "withdrawn");
                                }
                                return { sessionId, commandId: latestOp.command_id, closed: false, reason: haltedAfterIntent };
                            }
                            await handle.append(plan);
                            await handle.flush();
                            await this.options.onRecoverStep?.("recover.physical", sessionId);
                            if (!this.isDbOpen())
                                return undefined;
                            transaction(this.db, () => {
                                this.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestOp.command_id);
                                this.db.prepare("UPDATE cordis_task_roots SET lease_expires=NULL, interrupted=coalesce(interrupted,'crash-closed') WHERE session_id=?").run(sessionId);
                            });
                            const finalSeq = plan.at(-1).seq;
                            return {
                                sessionId,
                                commandId: latestOp.command_id,
                                closed: true,
                                phase: finalPhase,
                                ...(finalTurnId ? { turnId: finalTurnId } : {}),
                                sourceSeq: finalSeq,
                            };
                        }
                        finally {
                            await handle.close();
                        }
                    }
                    catch (error) {
                        // V-2: per-root error isolation — mark only the damaged root failed/tombstoned so healthy roots keep running.
                        const msg = error instanceof Error ? error.message : String(error);
                        if (this.isDbOpen()) {
                            try {
                                const cur = this.getRoot(sessionId);
                                transaction(this.db, () => {
                                    this.db.prepare("UPDATE cordis_task_roots SET failed=1, lease_expires=NULL, interrupted=coalesce(interrupted,'recover-error') WHERE session_id=?").run(sessionId);
                                    if (cur) {
                                        this.db.prepare("INSERT INTO cordis_task_tombstones(session_id,account_id,node_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING")
                                            .run(sessionId, cur.account_id, cur.node_id, "recover-error", this.diagnosticNow());
                                    }
                                });
                            }
                            catch {
                                // Best-effort fail-closed mark.
                            }
                        }
                        return { sessionId, closed: false, reason: "recover-error", error: msg };
                    }
                });
                if (entry)
                    report.push(entry);
                if (incompleteAuthority)
                    break;
            }
            // R2 N-9 / R3 N3-2: surface skipped roots once per state change and retry them with exponential backoff.
            const skippedNow = [...this.unrecoveredRoots].sort();
            const skippedKey = skippedNow.join("\n");
            if (skippedKey !== this.lastSkippedKey) {
                for (const sessionId of skippedNow) {
                    if (!this.lastSkipped.has(sessionId)) {
                        this.options.onError?.("recover-skipped", sessionId, new Error("root awaiting persistence or ownership"));
                    }
                }
                this.lastSkipped = new Set(skippedNow);
                this.lastSkippedKey = skippedKey;
            }
            if (skippedNow.length > 0) {
                const mono = this.monoNow();
                this.unrecoveredRetryAt = mono + this.unrecoveredBackoffMs;
                this.unrecoveredBackoffMs = Math.min(this.unrecoveredBackoffMs * 2, UNRECOVERED_RETRY_MAX_MS);
            }
            else {
                this.unrecoveredBackoffMs = UNRECOVERED_RETRY_INITIAL_MS;
                this.unrecoveredRetryAt = 0;
            }
            if (!incompleteAuthority && this.isDbOpen() && this.isAuthorityReady() && this.trustedTime().trusted) {
                this.recovered = true;
            }
            else {
                this.armDeferredLeases();
            }
            return report;
        }
        finally {
            this.recovering = false;
        }
    }
    /**
     * Reconcile all tracked roots and bindings against current applied grants.
     * Immediately writes tombstones and aborts in-flight submits before concurrently canceling live DSH Agents (P1-2).
     */
    async reconcileGrants() {
        if (!this.isDbOpen())
            return { confirmed: [], failed: [] };
        // R2 N-1: a DEFINITE revocation (committed in-window policy without the matching grant) tombstones the root.
        // R11: a TEMPORARY fence (pending restriction, trust halt, unloaded authority, untrusted time) takes no active
        // step here. New work is refused by `authorize()` and the grant checks, `renewLeases` stops renewing, and live
        // the lease expiry path handles the root. A managed turn may continue after expiry.
        const withdraw = new Map();
        const classify = (sessionId, accountId, nodeId, epoch) => {
            if (withdraw.has(sessionId))
                return;
            if (this.grantMatch(accountId, nodeId, epoch) === "changed")
                withdraw.set(sessionId, { accountId, nodeId });
        };
        if (this.isAuthorityReady() && this.trustedTime().trusted) {
            const activeRoots = this.db.prepare("SELECT session_id, account_id, node_id, grant_epoch FROM cordis_task_roots WHERE withdrawn=0 AND expired=0").all();
            for (const r of activeRoots)
                classify(r.session_id, r.account_id, r.node_id, r.grant_epoch);
            const activeBindings = this.db.prepare("SELECT b.session_id, b.account_id, b.node_id, b.grant_epoch FROM cordis_task_bindings b LEFT JOIN cordis_task_tombstones t ON b.session_id=t.session_id WHERE t.session_id IS NULL").all();
            for (const b of activeBindings)
                classify(b.session_id, b.account_id, b.node_id, b.grant_epoch);
        }
        for (const sessionId of this.pendingWithdrawals) {
            if (withdraw.has(sessionId))
                continue;
            const expected = this.expectedEpoch(sessionId);
            if (expected)
                withdraw.set(sessionId, { accountId: expected.accountId, nodeId: expected.nodeId });
        }
        // Phase 1 (P1-2 + R2 N-7): definite revocations are tombstoned and their in-flight prompts aborted synchronously.
        // Each target is isolated so one SQLite failure never skips the remaining targets; a failed write is retried.
        const failed = [];
        for (const [sessionId, { accountId, nodeId }] of withdraw) {
            try {
                this.markTerminatedImmediate(sessionId, accountId, nodeId, "withdrawn");
            }
            catch (error) {
                this.inFlightSubmits.get(sessionId)?.abort(new BridgeError("permission/denied"));
                this.pendingWithdrawals.add(sessionId);
                const msg = error instanceof Error ? error.message : String(error);
                pushBounded(this.retryErrors, { at: this.diagnosticNow(), sessionId, error: msg });
                this.options.onError?.("withdraw-mark", sessionId, error);
            }
        }
        // Phase 2 (P1-2): concurrently stop live Bot work so a slow session never head-of-line blocks others.
        const confirmed = [];
        await Promise.allSettled([...withdraw.keys()].map(sessionId => this.withSessionLock(sessionId, async () => {
            try {
                const outcome = await this.stopLiveSession(sessionId);
                if (this.getTombstone(sessionId)) {
                    this.pendingWithdrawals.delete(sessionId);
                    // T4: an undelivered stop is not confirmed; settleClaims re-checks the original trace.
                    if (outcome !== "undelivered") {
                        confirmed.push(sessionId);
                        this.claimStopConfirmed(sessionId);
                    }
                }
            }
            catch (error) {
                this.pendingWithdrawals.add(sessionId);
                const msg = error instanceof Error ? error.message : String(error);
                pushBounded(this.retryErrors, { at: this.diagnosticNow(), sessionId, error: msg });
                this.options.onError?.("withdraw-retry", sessionId, error);
                failed.push({ sessionId, error: msg });
            }
        })));
        // P5: retry held claims (1 s loop). The probe still decides every release.
        await this.settleClaims();
        confirmed.sort();
        failed.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
        return { confirmed, failed };
    }
    /**
     * Renew monotonic execution leases for active sessions while control-plane poll freshness,
     * trusted clock, and exact grant hold. Skips idle completed multi-turn sessions (P1-4 & P0-2).
     */
    async renewLeases() {
        const renewed = [];
        const skipped = [];
        const expired = [];
        if (!this.isDbOpen())
            return { renewed, skipped, expired };
        // P0-1: Retry deferred startup recovery automatically once authority + trusted time become ready.
        // R2 N-9 / R3 N3-2: also retry roots that were skipped for missing persistence or foreign ownership, with backoff.
        const unrecoveredDue = this.unrecoveredRoots.size > 0 && this.monoNow() >= this.unrecoveredRetryAt;
        if ((!this.recovered || unrecoveredDue) && this.isAuthorityReady() && this.trustedTime().trusted) {
            await this.recover().catch(error => {
                pushBounded(this.renewErrors, { at: this.diagnosticNow(), sessionId: null, error: error instanceof Error ? error.message : String(error) });
                this.options.onError?.("deferred-recover", null, error);
            });
        }
        const entries = [...this.leases.entries()];
        // Pre-check definite revocations synchronously so a hung prompt() on Session A never blocks Session B (P1-2).
        // R11: a temporary fence is not handled here at all; the lease is simply not renewed (see the locked phase).
        // R4 N4-3: remember which sessions THIS pass withdrew, so the locked phase stops only those, once.
        const stoppedHere = new Set();
        for (const [sessionId, entry] of entries) {
            if (this.grantMatch(entry.accountId, entry.nodeId, entry.epoch) !== "changed")
                continue;
            try {
                this.markTerminatedImmediate(sessionId, entry.accountId, entry.nodeId, "withdrawn");
                stoppedHere.add(sessionId);
            }
            catch (error) {
                this.inFlightSubmits.get(sessionId)?.abort(new BridgeError("permission/denied"));
                this.clearLease(sessionId);
                this.pendingWithdrawals.add(sessionId);
                pushBounded(this.renewErrors, { at: this.diagnosticNow(), sessionId, error: error instanceof Error ? error.message : String(error) });
            }
        }
        await Promise.allSettled(entries.map(async ([sessionId]) => {
            await this.withSessionLock(sessionId, async () => {
                if (!this.isDbOpen())
                    return;
                const current = this.leases.get(sessionId);
                const root = this.getRoot(sessionId);
                if (!current) {
                    // The pre-check above withdrew this session: stop its live Bot work once (R4 N4-3: only when this pass
                    // did it, never a session another pass already stopped).
                    if (stoppedHere.has(sessionId)) {
                        try {
                            if (await this.stopLiveSession(sessionId) !== "undelivered")
                                this.claimStopConfirmed(sessionId);
                        }
                        catch {
                            this.pendingWithdrawals.add(sessionId);
                        }
                        skipped.push({ sessionId, reason: "grant-changed" });
                    }
                    return;
                }
                if (!root || this.rootStoppedReason(root) || this.getTombstone(sessionId)) {
                    this.clearLease(sessionId);
                    skipped.push({ sessionId, reason: "stopped" });
                    return;
                }
                if (await this.isSessionIdle(sessionId)) {
                    this.clearLease(sessionId);
                    skipped.push({ sessionId, reason: "idle" });
                    return;
                }
                const match = this.grantMatch(current.accountId, current.nodeId, current.epoch);
                if (match === "changed") {
                    await this.terminateSessionUnlocked(sessionId, current.accountId, current.nodeId, "withdrawn").catch(() => undefined);
                    skipped.push({ sessionId, reason: "grant-changed" });
                    return;
                }
                if (match === "unavailable") {
                    // R11: temporary fence. Do not renew; the armed lease timer ends live Bot work at its deadline.
                    skipped.push({ sessionId, reason: "authority-unavailable" });
                    return;
                }
                const clock = this.trustedTime();
                const ttl = this.leaseTtlMs(current.expiresAt);
                if (ttl === null) {
                    if (this.monoNow() >= current.deadlineMono || clock.now >= current.expiresAt) {
                        await this.terminateSessionUnlocked(sessionId, current.accountId, current.nodeId, "expired").catch(() => undefined);
                        expired.push(sessionId);
                    }
                    else {
                        skipped.push({ sessionId, reason: "stale-control" });
                    }
                    return;
                }
                if (!this.isDbOpen())
                    return;
                transaction(this.db, () => {
                    this.db.prepare("UPDATE cordis_task_roots SET lease_expires=? WHERE session_id=?").run(clock.now + ttl, sessionId);
                });
                this.armLease(sessionId, ttl, current.expiresAt, current.accountId, current.nodeId, current.epoch);
                renewed.push({ sessionId, leaseTtlMs: ttl });
            });
        }));
        return { renewed, skipped, expired };
    }
    startLoops(options = {}) {
        const renewMs = options.renewIntervalMs ?? 5_000;
        const retryMs = options.retryIntervalMs ?? 1_000;
        if (!this.renewTimer) {
            this.renewTimer = setInterval(() => {
                if (this.renewing || this.closed)
                    return;
                this.renewing = true;
                void this.renewLeases()
                    .catch(error => {
                    pushBounded(this.renewErrors, { at: this.diagnosticNow(), sessionId: null, error: error instanceof Error ? error.message : String(error) });
                    this.options.onError?.("renew-loop", null, error);
                })
                    .finally(() => { this.renewing = false; });
            }, renewMs);
            this.renewTimer.unref();
        }
        if (!this.retryTimer) {
            this.retryTimer = setInterval(() => {
                if (this.retrying || this.closed)
                    return;
                this.retrying = true;
                void this.reconcileGrants()
                    .catch(error => {
                    pushBounded(this.retryErrors, { at: this.diagnosticNow(), sessionId: null, error: error instanceof Error ? error.message : String(error) });
                    this.options.onError?.("withdraw-loop", null, error);
                })
                    .finally(() => { this.retrying = false; });
            }, retryMs);
            this.retryTimer.unref();
        }
    }
    authorize(command, payload, recheck, actor, statusOnly = false) {
        need(this.isDbOpen() && this.recovered && this.isAuthorityReady());
        const now = this.requireTrustedNow();
        recheck();
        if (payload === undefined) {
            // U3 + P1-4: digest-only read-only status with full auth parity (including archived, failed, and workspace membership).
            const liveGrant = this.safeGrant(command.accountId, command.nodeId);
            need(actor && SCOPE_FIELDS.every(k => actor[k] === command[k])
                && command.hostId === this.options.hostId
                && Number.isSafeInteger(liveGrant));
            const owner = this.ownerKey(actor, command.taskId);
            if (command.kind === "bind") {
                const row = this.getBindingByCommand(command.commandId);
                if (row) {
                    const actions = JSON.parse(row.actions);
                    const root = this.getRoot(row.session_id);
                    need(row.owner === owner && row.task_id === command.taskId && this.isWorkspaceKnown(row.workspace)
                        && !this.isSessionArchived(row.session_id)
                        && row.payload_digest === command.payloadDigest
                        && Number.isSafeInteger(row.expires_at) && now < row.expires_at
                        && liveGrant === row.grant_epoch
                        && Array.isArray(actions) && actions.length > 0 && actions.every(a => this.actions.includes(a))
                        && !this.getTombstone(row.session_id)
                        && !root?.withdrawn && !root?.expired && !root?.failed);
                }
                try {
                    this.journal.status(command);
                }
                catch {
                    denied();
                }
                return;
            }
            const op = this.getOpByCommand(command.commandId);
            if (!op) {
                const saved = this.claimIntent(command.commandId);
                const receipt = this.journal.status(command);
                if (receipt?.refusal)
                    need(saved && this.refusal(command, receipt.requestId)?.refusalDigest === receipt.refusalDigest);
                if (saved) {
                    const { intent } = saved;
                    const root = this.getRoot(intent.sessionId);
                    const bound = this.getBindingBySession(intent.sessionId);
                    need(intent.owner === owner && taskHash(intent.command) === taskHash(command) && intent.grantEpoch === liveGrant
                        && now < intent.expiresAt && intent.actions.length && intent.actions.every(a => this.actions.includes(a))
                        && this.isWorkspaceKnown(intent.workspace) && !this.isSessionArchived(intent.sessionId)
                        && !this.getTombstone(intent.sessionId) && !root?.withdrawn && !root?.expired && !root?.failed
                        && (bound ? bound.owner === owner && bound.task_id === command.taskId && bound.workspace === intent.workspace
                            : this.isSessionInWorkspace(intent.workspace, intent.sessionId)));
                }
                return;
            }
            const actions = JSON.parse(op.actions);
            const root = this.getRoot(op.session_id);
            const bound = this.getBindingBySession(op.session_id);
            need(op.owner === owner && op.task_id === command.taskId && op.payload_digest === command.payloadDigest
                && this.isWorkspaceKnown(op.workspace)
                && !this.isSessionArchived(op.session_id)
                && Number.isSafeInteger(op.expires_at) && now < op.expires_at
                && liveGrant === op.grant_epoch
                && Array.isArray(actions) && actions.length > 0 && actions.every(a => this.actions.includes(a))
                && (bound
                    ? (bound.owner === owner && bound.task_id === command.taskId && bound.workspace === op.workspace)
                    : this.isSessionInWorkspace(op.workspace, op.session_id))
                && !this.getTombstone(op.session_id)
                && !root?.withdrawn && !root?.expired && !root?.failed);
            try {
                this.journal.status(command);
            }
            catch {
                denied();
            }
            return;
        }
        const body = payload;
        const scope = body?.scope;
        const target = body?.target;
        const actions = body?.actions;
        const expiresAt = body?.expiresAt;
        const liveGrant = this.safeGrant(command.accountId, command.nodeId);
        need(scope && target && SCOPE_FIELDS.every(k => scope[k] === command[k])
            && target.hostId === command.hostId && command.hostId === this.options.hostId
            && typeof target.workspaceId === "string" && this.isWorkspaceKnown(target.workspaceId)
            && Array.isArray(actions) && actions.length > 0 && actions.every(a => this.actions.includes(a))
            && typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && now < expiresAt
            && typeof target.grantEpoch === "number" && Number.isSafeInteger(target.grantEpoch)
            && liveGrant === target.grantEpoch);
        const owner = this.ownerKey(scope, command.taskId);
        if (command.kind === "message") {
            need(typeof target.sessionId === "string" && VALID_TOKEN.test(target.sessionId)
                && Array.isArray(body?.messages) && body.messages.length > 0);
            const sessionId = target.sessionId;
            need(!this.isSessionArchived(sessionId));
            need(!this.getTombstone(sessionId));
            const root = this.getRoot(sessionId);
            if (root) {
                need(!root.withdrawn && !root.expired && !root.failed
                    && (statusOnly || root.interrupted === null)
                    && root.owner === owner && root.workspace === target.workspaceId && root.grant_epoch === target.grantEpoch);
            }
            const bound = this.getBindingBySession(sessionId);
            if (bound) {
                need(bound.owner === owner && bound.task_id === command.taskId && bound.workspace === target.workspaceId);
            }
            else {
                // Resuming an existing native DSH session: must be an unarchived member of the exact workspace.
                need(this.isSessionInWorkspace(target.workspaceId, sessionId));
            }
        }
        else {
            need(target.sessionId === undefined);
        }
    }
    environmentCurrent(account, workspace, env) {
        const ws = this.options.workspaceRegistry?.()?.get(workspace);
        if (!ws || ws.id !== workspace || !env.current(ws.path) || !Number.isSafeInteger(env.environmentRevision)
            || env.environmentRevision <= 0 || !VALID_TOKEN.test(env.projectId) || !VALID_TOKEN.test(env.versionFamily)
            || env.versionFamily === "default" || !env.identity)
            return false;
        // Never accept a rollback or a replacement instance reusing the same revision, even after restart.
        this.db.prepare(`INSERT INTO cordis_task_environments VALUES(?,?,?,?) ON CONFLICT(account,workspace)
      DO UPDATE SET revision=excluded.revision,identity=excluded.identity WHERE revision<excluded.revision`)
            .run(account, workspace, env.environmentRevision, env.identity);
        return !!this.db.prepare(`SELECT 1 FROM cordis_task_environments WHERE account=? AND workspace=? AND revision=? AND identity=?`)
            .get(account, workspace, env.environmentRevision, env.identity);
    }
    running(sessionId) {
        const agent = this.options.agents?.()?.get(sessionId);
        // rc.4 also reports running=false for passive history with no live queue.
        if (!agent)
            return undefined;
        if (agent.status === "running")
            return true;
        if (agent.status !== "idle" || !Array.isArray(agent.inbox?.nextStep) || !Array.isArray(agent.inbox?.nextTurn))
            return undefined;
        return agent.inbox.nextStep.length > 0 || agent.inbox.nextTurn.length > 0;
    }
    /**
     * A4: read-only ledger view of one workspace. `absent` without the optional view (earlier behaviour). A throw is
     * `unknown`. Discovery shows idle only for `clear`; bind refuses only a proven `conflict`, because an unknown
     * inventory still reaches submit, where the ledger records a durable `unverified` refusal before any prompt.
     */
    resourceConflict(workspaceId) {
        const claims = this.options.resourceClaims;
        if (!claims?.conflicts)
            return "absent";
        try {
            const view = claims.conflicts({ hostId: this.options.hostId, workspaceId });
            return view.state === "clear" || view.state === "conflict" ? view.state : "unknown";
        }
        catch {
            return "unknown";
        }
    }
    workspaceRunning(workspaceId) {
        const ws = this.options.workspaceRegistry?.()?.get(workspaceId);
        if (!ws || !this.options.agents?.())
            return undefined;
        const states = ws.sessionIds.map(id => this.running(id));
        return states.includes(undefined) ? undefined : states.includes(true);
    }
    async verifyEnvironment(command, target, actions) {
        const { workspaceId, sessionId } = target;
        const expected = target;
        const env = (await this.options.taskEnvironments?.(command.accountId, workspaceId))?.get(workspaceId);
        need(env && this.isDbOpen() && this.environmentCurrent(command.accountId, workspaceId, env)
            && env.projectId === expected.projectId && env.versionFamily === expected.versionFamily
            && env.environmentRevision === expected.environmentRevision && env.policyRevision === expected.policyRevision
            && actions.every(action => env.actions.includes(action)));
        const ready = !sessionId || await env.sessionReady(sessionId);
        const check = (checkWorkspace = true) => {
            need(this.isDbOpen() && this.environmentCurrent(command.accountId, workspaceId, env));
            if (sessionId) {
                need(this.isSessionInWorkspace(workspaceId, sessionId) && !this.isSessionArchived(sessionId));
                const running = this.running(sessionId);
                // A missing agent may reach the ledger only to obtain an ownerRun refusal.
                if (checkWorkspace || running !== undefined)
                    need(ready && running === false);
            }
            if (checkWorkspace)
                need(this.workspaceRunning(workspaceId) === false);
        };
        // Let the claim ledger record a competing session as a proven pre-prompt refusal.
        // An acquired claim still requires the full workspace check before starting an operation.
        check(command.kind !== "message" || !this.options.resourceClaims);
        return check;
    }
    adapter(recheck, statusOnly) {
        const self = this;
        return {
            authorize: (command, payload, actor) => self.authorize(command, payload, recheck, actor, statusOnly),
            async bind(command, requestId, payload) {
                const body = payload;
                const sessionId = `s_${sha256(`${command.commandId}\0${requestId}`).slice(0, 32)}`;
                return self.withSessionLock(sessionId, async () => {
                    need(self.isDbOpen());
                    recheck();
                    need(!self.getTombstone(sessionId) && !self.isSessionArchived(sessionId));
                    const current = await self.verifyEnvironment(command, body.target, body.actions);
                    self.authorize(command, payload, recheck, body.scope);
                    const owner = self.ownerKey(body.scope, command.taskId);
                    const actorDigest = taskHash(body.scope);
                    transaction(self.db, () => {
                        self.db.prepare(`INSERT INTO cordis_task_bindings(
                session_id,command_id,request_id,owner,actor,account_id,node_id,task_id,workspace,expires_at,grant_epoch,actions,payload_digest,created_on_host
              ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0) ON CONFLICT DO NOTHING`).run(sessionId, command.commandId, requestId, owner, actorDigest, command.accountId, command.nodeId, command.taskId, body.target.workspaceId, body.expiresAt, body.target.grantEpoch, JSON.stringify(body.actions), command.payloadDigest);
                        const row = self.getBindingByCommand(command.commandId);
                        need(row?.session_id === sessionId && row.request_id === requestId);
                    });
                    recheck();
                    current();
                    // A4: a claim taken while this bind awaited. No session is created; the intent stays unknown because bind
                    // has no refusal receipt. Synchronous up to the create call, so a claim committed earlier in this process is seen.
                    need(self.resourceConflict(body.target.workspaceId) !== "conflict");
                    const created = await self.options.sessionController.create({ workspaceId: body.target.workspaceId, sessionId });
                    need(created?.sessionId === sessionId);
                    // P0-3: Force header materialization onto disk before marking `created_on_host = 1` and returning `bound`
                    // so real DSH 0.2.2-rc.4 lazy JsonlSessionPersistence survives a pre-submit crash.
                    await self.flushDurability(sessionId);
                    need(self.isDbOpen());
                    recheck();
                    need(!self.getTombstone(sessionId));
                    transaction(self.db, () => {
                        self.db.prepare("UPDATE cordis_task_bindings SET created_on_host=1 WHERE command_id=?").run(command.commandId);
                    });
                    return sessionId;
                });
            },
            async submit(command, requestId, payload, check) {
                const body = payload;
                const sessionId = body.target.sessionId;
                const text = body.messages.map(m => m.text).join("\n\n");
                need(typeof text === "string" && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text) && text.trim().length > 0);
                const textDigest = sha256(text);
                const owner = self.ownerKey(body.scope, command.taskId);
                return self.withSessionLock(sessionId, async () => {
                    need(self.isDbOpen());
                    check();
                    const now = self.requireTrustedNow();
                    need(!self.getTombstone(sessionId) && !self.isSessionArchived(sessionId));
                    const existingRoot = self.getRoot(sessionId);
                    need(!existingRoot || (!existingRoot.withdrawn && !existingRoot.expired && !existingRoot.failed && existingRoot.interrupted === null));
                    // Enforce single-flight per session: reject while a previous op on this session is still open.
                    const openOps = self.db.prepare("SELECT * FROM cordis_task_ops WHERE session_id=? AND command_id<>? AND closed=0 ORDER BY rowid DESC").all(sessionId, command.commandId);
                    if (openOps.length > 0) {
                        const latestPrior = openOps[0];
                        const snap = await self.readSessionEvents(sessionId);
                        need(self.isDbOpen());
                        const priorTrace = snap
                            ? inspectCordisTaskEvents(snap.events, latestPrior.request_id, latestPrior.text_digest, snap.inheritedEventCount)
                            : null;
                        need(priorTrace && priorTrace.status === "completed");
                        transaction(self.db, () => {
                            self.db.prepare("UPDATE cordis_task_ops SET closed=1 WHERE command_id=?").run(latestPrior.command_id);
                        });
                        self.claimSettled(sessionId, latestPrior.command_id);
                    }
                    const current = await self.verifyEnvironment(command, body.target, body.actions);
                    // R11: re-check after the awaited log read and before any op row or lease is written. From here to the
                    // prompt there is no await, so a fence that starts meanwhile leaves no op and no lease behind.
                    check();
                    const ttl = self.leaseTtlMs(body.expiresAt);
                    need(ttl !== null);
                    // P5: take the exclusive host claim before any op row, lease or prompt (synchronous, no await).
                    const claimed = self.options.resourceClaims ? {
                        command, requestId, sessionId, owner, workspace: body.target.workspaceId, intentId: randomUUID(),
                        grantEpoch: body.target.grantEpoch, expiresAt: body.expiresAt, actions: body.actions,
                    } : undefined;
                    if (claimed) {
                        // A completed earlier turn of this session may still hold the same resources.
                        self.releaseClaims(sessionId);
                        const receipt = self.acquireClaim(claimed);
                        if (receipt)
                            return { accepted: false, receipt };
                    }
                    // Only the synchronous caller knows prompt was never invoked. A crash after the op
                    // commit cannot use this path, even if the host log is empty.
                    const neverPrompted = () => {
                        if (!claimed || !self.isDbOpen())
                            return;
                        transaction(self.db, () => {
                            const saved = self.claimIntent(command.commandId);
                            if (saved?.stage === "pending")
                                self.decideClaim(claimed, "unverified");
                            if (saved?.stage === "started") {
                                need(taskHash(saved.intent) === taskHash(claimed));
                                need(self.db.prepare(`UPDATE cordis_task_ops SET closed=1 WHERE command_id=? AND request_id=? AND closed=0`)
                                    .run(command.commandId, requestId).changes === 1);
                                need(self.db.prepare(`UPDATE cordis_task_claim_intents SET stage='unverified',digest=? WHERE command_id=? AND stage='started'`)
                                    .run(taskHash([claimed, "unverified"]), command.commandId).changes === 1);
                            }
                            self.db.prepare("UPDATE cordis_task_claims SET releasable=1 WHERE command_id=? AND state='held'").run(command.commandId);
                        });
                        self.releaseClaims(sessionId);
                    };
                    try {
                        transaction(self.db, () => {
                            const remaining = self.leaseTtlMs(body.expiresAt);
                            need(remaining !== null);
                            const leaseExpires = Math.min(now + ttl, self.requireTrustedNow() + remaining);
                            if (claimed) {
                                check();
                                current();
                                self.decideClaim(claimed, "started");
                            }
                            need(!self.getTombstone(sessionId));
                            const root = self.getRoot(sessionId);
                            if (root) {
                                need(!root.withdrawn && !root.expired && !root.failed && root.interrupted === null
                                    && root.owner === owner && root.workspace === body.target.workspaceId && root.grant_epoch === body.target.grantEpoch);
                                self.db.prepare("UPDATE cordis_task_roots SET instance=?, lease_expires=? WHERE session_id=?")
                                    .run(self.instance, leaseExpires, sessionId);
                            }
                            else {
                                self.db.prepare(`INSERT INTO cordis_task_roots(session_id,account_id,node_id,owner,actor,workspace,grant_epoch,instance,lease_expires)
                   VALUES(?,?,?,?,?,?,?,?,?)`).run(sessionId, command.accountId, command.nodeId, owner, taskHash(body.scope), body.target.workspaceId, body.target.grantEpoch, self.instance, leaseExpires);
                            }
                            self.db.prepare(`INSERT INTO cordis_task_ops(
                  command_id,request_id,session_id,owner,account_id,node_id,task_id,workspace,grant_epoch,expires_at,payload_digest,text_digest,actions
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(command.commandId, requestId, sessionId, owner, command.accountId, command.nodeId, command.taskId, body.target.workspaceId, body.target.grantEpoch, body.expiresAt, command.payloadDigest, textDigest, JSON.stringify(body.actions));
                            const saved = self.getOpByCommand(command.commandId);
                            need(saved?.request_id === requestId && saved.text_digest === textDigest && saved.payload_digest === command.payloadDigest);
                        });
                    }
                    catch (error) {
                        neverPrompted();
                        throw error;
                    }
                    // Arm the monotonic 35 s execution lease BEFORE waking DSH so even an immediate disconnect stops the turn.
                    const controller = new AbortController();
                    let prompted = false;
                    try {
                        const remaining = self.leaseTtlMs(body.expiresAt);
                        need(remaining !== null);
                        self.armLease(sessionId, Math.min(ttl, remaining), body.expiresAt, command.accountId, command.nodeId, body.target.grantEpoch);
                        self.inFlightSubmits.set(sessionId, controller);
                        check();
                        need(self.leaseTtlMs(body.expiresAt) !== null);
                        current();
                        prompted = true;
                        const res = await self.options.sessionController.prompt({ sessionId, requestId, mode: "queue", content: [{ type: "text", text }] }, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]));
                        need(res?.accepted === true);
                        await self.flushDurability(sessionId);
                        need(self.isDbOpen());
                        const rootAfter = self.getRoot(sessionId);
                        if (self.getTombstone(sessionId) || rootAfter?.withdrawn || rootAfter?.expired) {
                            await self.stopLiveSession(sessionId).then(outcome => { if (outcome !== "undelivered")
                                self.claimStopConfirmed(sessionId); }, () => undefined);
                            denied();
                        }
                        check();
                        return { accepted: true, sessionId };
                    }
                    catch (error) {
                        // P5: once prompt() was called the run may have been admitted (even if it rejected), so the claim stays
                        // held until a terminal trace or a confirmed stop and the probe prove the run finished.
                        if (!prompted)
                            neverPrompted();
                        throw error;
                    }
                    finally {
                        if (self.inFlightSubmits.get(sessionId) === controller)
                            self.inFlightSubmits.delete(sessionId);
                    }
                });
            },
            async evidence(command, requestId) {
                if (!self.isDbOpen())
                    return undefined;
                if (command.kind === "bind") {
                    const row = self.getBindingByCommand(command.commandId);
                    if (!row || row.request_id !== requestId)
                        return undefined;
                    if (self.getTombstone(row.session_id))
                        return undefined;
                    // P0-3: Verify real host/persistence artifact existence rather than blindly trusting `created_on_host === 1`.
                    const existsLiveOrWorkspace = self.options.sessions?.()?.get(row.session_id) !== undefined
                        || self.isSessionInWorkspace(row.workspace, row.session_id);
                    const hasPersistence = self.options.sessionPersistence?.() !== undefined;
                    const verifiedOnHost = hasPersistence
                        ? await self.hasPersistedSession(row.session_id)
                        : (row.created_on_host === 1 && existsLiveOrWorkspace) || existsLiveOrWorkspace;
                    return verifiedOnHost ? { requestId, phase: "bound", sessionId: row.session_id } : undefined;
                }
                const op = self.getOpByCommand(command.commandId);
                if (!op)
                    return self.refusal(command, requestId);
                need(op.request_id === requestId && op.payload_digest === command.payloadDigest);
                const root = self.getRoot(op.session_id);
                if (!root || self.getTombstone(op.session_id) || root.withdrawn || root.expired || root.failed) {
                    return undefined;
                }
                const snapshot = await self.readSessionEvents(op.session_id);
                recheck();
                if (!snapshot)
                    return undefined;
                const trace = inspectCordisTaskEvents(snapshot.events, op.request_id, op.text_digest, snapshot.inheritedEventCount);
                if (trace.status === "missing" || trace.status === "corrupted")
                    return undefined;
                // P0-2: Opportunistically record closed=1 and clear active lease_expires whenever evidence observes a terminal phase.
                if (TERMINAL_PHASES.has(trace.status)) {
                    self.markOpClosedIfOpen(op.session_id, op.command_id);
                    // P5: only this exact command's claim becomes releasable; a later turn keeps its own claim.
                    self.claimSettled(op.session_id, op.command_id);
                    // R11: a status read for an earlier turn must not drop the lease of a later, still open Bot turn.
                    const stillOpen = self.db.prepare("SELECT 1 FROM cordis_task_ops WHERE session_id=? AND closed=0 LIMIT 1").get(op.session_id);
                    if (!stillOpen)
                        self.clearLease(op.session_id);
                }
                if (trace.status === "queued" || (trace.status === "cancelled" && trace.turnId === undefined)) {
                    need(typeof trace.sourceSeq === "number" && Number.isSafeInteger(trace.sourceSeq) && trace.sourceSeq >= 0);
                    return { requestId, phase: trace.status, sessionId: op.session_id, sourceSeq: trace.sourceSeq };
                }
                need(typeof trace.turnId === "string" && VALID_TOKEN.test(trace.turnId)
                    && typeof trace.sourceSeq === "number" && Number.isSafeInteger(trace.sourceSeq) && trace.sourceSeq >= 0);
                return { requestId, phase: trace.status, sessionId: op.session_id, turnId: trace.turnId, sourceSeq: trace.sourceSeq };
            },
        };
    }
    /** `BridgeTaskCommands.run` entry point for `/mobile/bot-v2`. */
    async run(command, payload, statusOnly, recheck, actor) {
        const adapter = this.adapter(recheck, statusOnly);
        if (!statusOnly && command.kind === "bind" && this.options.resourceClaims?.conflicts) {
            // A4: refuse a first bind to an overlapping workspace before any host intent exists, so nothing is left
            // unknown on the host. An existing intent is never refused here: the original IDs must stay reconcilable.
            need(payload !== undefined && taskHash(payload) === command.payloadDigest);
            adapter.authorize(command, payload, actor);
            const workspaceId = payload.target?.workspaceId;
            need(typeof workspaceId === "string");
            if (!this.journal.status(command))
                need(this.resourceConflict(workspaceId) !== "conflict");
        }
        return new HostCommands(this.journal, adapter).run(command, payload, statusOnly, actor);
    }
    /**
     * Real `task/discover` inventory projection over `ctx.workspaceRegistry` + `ctx.agents` + `cordis_task_bindings`.
     * Exposes only sanitized titles (never absolute host paths) and isolates bound sessions per actor.
     */
    async discover(scope, args) {
        need(this.isDbOpen() && this.recovered && this.isAuthorityReady());
        scope.authorize();
        const lease = scope.taskLease?.payload;
        need(lease && lease.purpose === "discover");
        const actorObj = args.scope;
        const actorDigest = taskHash(actorObj);
        const filter = (args.filter ?? {});
        const limit = typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 50 ? args.limit : 50;
        const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
        let offset = 0;
        if (cursor !== undefined) {
            const m = /^p_(\d+)$/.exec(cursor);
            need(m !== null);
            offset = Number(m[1]);
            need(Number.isSafeInteger(offset) && offset >= 0);
        }
        const trustedNow = scope.trustedNow ? scope.trustedNow() : this.requireTrustedNow();
        const policyExp = this.options.policyExpiresAt?.();
        // Use the stable signed policy expiry so repeated TaskService.refresh() calls produce an identical target fingerprint within one policyRevision.
        const candidateExpiresAt = policyExp && policyExp > trustedNow ? policyExp : lease.expiresAt;
        const catalogRevision = this.options.catalogRevision?.() ?? 0;
        const environments = await this.options.taskEnvironments?.(scope.accountId, filter.workspaceId).catch(() => undefined);
        scope.authorize();
        const reg = this.options.workspaceRegistry?.();
        const bindingsBySession = new Map();
        for (const row of this.db.prepare("SELECT * FROM cordis_task_bindings").all()) {
            bindingsBySession.set(row.session_id, { ...row });
        }
        const rootsBySession = new Map();
        for (const row of this.db.prepare("SELECT * FROM cordis_task_roots").all()) {
            rootsBySession.set(row.session_id, { ...row });
        }
        // P1-3: Extract titles from real DSH 0.2.2-rc.4 `SessionSummary.projections.values.title` as well as flat `item.title`.
        const titles = new Map();
        if (this.options.sessionController.list) {
            try {
                const listed = await this.options.sessionController.list({}, AbortSignal.timeout(3_000));
                for (const item of listed.items ?? []) {
                    const sid = typeof item.sessionId === "string" ? item.sessionId : typeof item.id === "string" ? item.id : undefined;
                    const rawTitle = extractSummaryTitle(item);
                    if (sid && typeof rawTitle === "string")
                        titles.set(sid, rawTitle);
                }
            }
            catch {
                // Non-fatal: fallback to sanitized sessionId.
            }
        }
        const all = [];
        const archivedSet = new Set(reg?.archivedSessionIds ?? []);
        const workspaces = reg ? reg.list() : [];
        for (const ws of workspaces) {
            if (!VALID_TOKEN.test(ws.id))
                continue;
            const evidence = environments?.get(ws.id);
            const env = evidence && evidence.policyRevision === lease.policyRevision && this.environmentCurrent(scope.accountId, ws.id, evidence)
                ? evidence : undefined;
            const projectId = env?.projectId ?? ws.id;
            const versionFamily = env?.versionFamily ?? "unknown";
            const enforceableActions = env && scope.taskWrites ? this.actions.filter(a => env.actions.includes(a)) : [];
            const wsTitle = sanitizeDisplayTitle(ws.title, ws.id);
            const base = {
                hostId: this.options.hostId,
                projectId,
                versionFamily,
                workspaceId: ws.id,
                registered: true,
                online: true,
                environmentRevision: env?.environmentRevision ?? 0,
                catalogRevision,
                grantEpoch: lease.botHostGrantEpoch,
                policyRevision: lease.policyRevision,
                switchRevision: 0,
                enforceableActions,
                skillIds: [],
                connectorRevisions: {},
                expiresAt: candidateExpiresAt,
            };
            const running = this.workspaceRunning(ws.id);
            if (!filter.sessionId) {
                all.push({ ...base, title: wsTitle, archived: false, ...(running === undefined ? {} : { running }), enforceableActions: running === false ? enforceableActions : [] });
            }
            for (const sid of ws.sessionIds) {
                if (!VALID_TOKEN.test(sid))
                    continue;
                const bound = bindingsBySession.get(sid);
                if (bound && bound.actor !== actorDigest)
                    continue;
                const root = rootsBySession.get(sid);
                if (root && root.actor !== actorDigest)
                    continue;
                all.push({
                    ...base,
                    sessionId: sid,
                    title: sanitizeDisplayTitle(titles.get(sid), sid),
                    archived: archivedSet.has(sid),
                    ...(running === undefined ? {} : { running }),
                    // A running managed root still needs the original fingerprint for read-only status.
                    enforceableActions: running === undefined || (running && !root) || archivedSet.has(sid) ? [] : enforceableActions,
                });
            }
        }
        const filtered = all.filter(item => (!filter.hostId || item.hostId === filter.hostId)
            && (!filter.projectId || item.projectId === filter.projectId)
            && (!filter.versionFamily || item.versionFamily === filter.versionFamily)
            && (!filter.workspaceId || item.workspaceId === filter.workspaceId)
            && (!filter.sessionId || item.sessionId === filter.sessionId));
        const slice = filtered.slice(offset, offset + limit);
        for (const item of slice) {
            const workspace = String(item.workspaceId);
            const env = environments?.get(workspace);
            if (env && item.environmentRevision && scope.taskWrites && typeof item.sessionId === "string" && item.running === false && !item.archived && !await env.sessionReady(item.sessionId)) {
                delete item.running;
                item.enforceableActions = [];
            }
        }
        scope.authorize();
        // A completed turn can still own descendants. Only the ledger can clear this fence.
        const held = new Set(this.options.resourceClaims ? this.db.prepare("SELECT session_id FROM cordis_task_claims WHERE state IN ('held','acquiring')").all().map(row => String(row.session_id)) : []);
        for (const item of slice) {
            const workspace = String(item.workspaceId);
            const env = environments?.get(workspace);
            if (env && item.environmentRevision) {
                need(this.environmentCurrent(scope.accountId, workspace, env));
                const running = this.workspaceRunning(workspace);
                // A pinned lookup of the original managed session must still be able to
                // reconcile the command that owns the claim. Never advertise it as idle.
                if (running === false && item.running === false && typeof item.sessionId === 'string'
                    && filter.sessionId === item.sessionId && held.has(item.sessionId) && rootsBySession.has(item.sessionId)) {
                    item.running = true;
                }
                else if (running === undefined || (!running && held.size && reg?.get(workspace)?.sessionIds.some(id => held.has(id)))) {
                    delete item.running;
                    item.enforceableActions = [];
                }
                else if (running) {
                    item.running = true;
                    if (typeof item.sessionId !== "string" || !rootsBySession.has(item.sessionId))
                        item.enforceableActions = [];
                }
                if (typeof item.sessionId === "string" && (!this.isSessionInWorkspace(workspace, item.sessionId)
                    || this.isSessionArchived(item.sessionId)))
                    item.enforceableActions = [];
            }
        }
        // A4: an alias, nested directory or shared resource of a held claim in another workspace is never idle.
        const clear = new Map();
        for (const item of slice) {
            if (item.running !== false)
                continue;
            const workspace = String(item.workspaceId);
            if (!clear.has(workspace))
                clear.set(workspace, ["clear", "absent"].includes(this.resourceConflict(workspace)));
            if (!clear.get(workspace)) {
                delete item.running;
                item.enforceableActions = [];
            }
        }
        const nextCursor = offset + slice.length < filtered.length ? `p_${offset + slice.length}` : undefined;
        scope.authorize();
        return nextCursor ? { items: slice, nextCursor } : { items: slice };
    }
    /**
     * Read-only verification for `/mobile/bot-v2` `task/pending`: returns true only when
     * `(actor, taskId, sessionId)` matches an active, non-withdrawn, non-tombstoned,
     * non-archived binding or root for the currently applied grant.
     */
    isTaskSessionBound(actor, taskId, sessionId) {
        if (!this.isDbOpen() || !this.recovered || !this.isAuthorityReady())
            return false;
        const clock = this.trustedTime();
        if (!clock.trusted)
            return false;
        const accountId = actor.accountId;
        const nodeId = actor.nodeId;
        if (typeof accountId !== "string" || typeof nodeId !== "string")
            return false;
        const liveGrant = this.safeGrant(accountId, nodeId);
        if (liveGrant === undefined)
            return false;
        if (this.isSessionArchived(sessionId) || this.getTombstone(sessionId))
            return false;
        const owner = this.ownerKey(actor, taskId);
        const actorDigest = taskHash(actor);
        const root = this.getRoot(sessionId);
        if (root && (root.withdrawn || root.expired || root.failed))
            return false;
        const binding = this.getBindingBySession(sessionId);
        if (binding) {
            if (binding.owner !== owner
                || binding.actor !== actorDigest
                || binding.account_id !== accountId
                || binding.node_id !== nodeId
                || binding.task_id !== taskId
                || binding.grant_epoch !== liveGrant
                || !this.isWorkspaceKnown(binding.workspace)
                || !this.isSessionInWorkspace(binding.workspace, sessionId)) {
                return false;
            }
            if (root) {
                if (root.owner !== owner
                    || root.actor !== actorDigest
                    || root.account_id !== accountId
                    || root.node_id !== nodeId
                    || root.grant_epoch !== liveGrant
                    || root.workspace !== binding.workspace) {
                    return false;
                }
            }
            else if (binding.created_on_host !== 1) {
                return false;
            }
            const latestOp = this.db.prepare("SELECT expires_at, grant_epoch FROM cordis_task_ops WHERE session_id=? AND task_id=? AND owner=? ORDER BY rowid DESC LIMIT 1").get(sessionId, taskId, owner);
            if (latestOp && latestOp.grant_epoch !== liveGrant)
                return false;
            const effectiveExpiresAt = typeof latestOp?.expires_at === "number" && Number.isSafeInteger(latestOp.expires_at)
                ? Math.max(binding.expires_at, latestOp.expires_at)
                : binding.expires_at;
            return Number.isSafeInteger(effectiveExpiresAt) && clock.now < effectiveExpiresAt;
        }
        if (!root)
            return false;
        if (root.owner !== owner
            || root.actor !== actorDigest
            || root.account_id !== accountId
            || root.node_id !== nodeId
            || root.grant_epoch !== liveGrant
            || !this.isWorkspaceKnown(root.workspace)
            || !this.isSessionInWorkspace(root.workspace, sessionId)) {
            return false;
        }
        const latestOp = this.db.prepare("SELECT expires_at, grant_epoch, workspace, account_id, node_id FROM cordis_task_ops WHERE session_id=? AND task_id=? AND owner=? ORDER BY rowid DESC LIMIT 1").get(sessionId, taskId, owner);
        if (!latestOp)
            return false;
        return latestOp.account_id === accountId
            && latestOp.node_id === nodeId
            && latestOp.grant_epoch === liveGrant
            && latestOp.workspace === root.workspace
            && typeof latestOp.expires_at === "number"
            && Number.isSafeInteger(latestOp.expires_at)
            && clock.now < latestOp.expires_at;
    }
    /**
     * Read-only verification for the `/mobile/bot-v2` read methods (`task/pending`, `task/export/*`).
     *
     * Unlike {@link isTaskSessionBound} this ignores the execution / route `expires_at` (at most five minutes
     * after the last bind or submit), because deliverables and settled prompts usually appear after it. Instead
     * the binding stays readable for {@link TASK_READ_WINDOW_MS} after its last recorded activity.
     * - `readable`: the binding or resumed root exists for this exact actor, task and session under the applied grant.
     * - `denied`: a real authority failure (grant revoked or rotated, actor/task/account/node mismatch, tombstoned or
     *   stopped root). Callers report `permission/denied`.
     * - `gone`: the target simply no longer exists (no binding, archived, moved out of its workspace, or the read
     *   window ended). Callers report a non-destructive `dsh/target-changed`.
     * - `unavailable`: a temporary authority fence (not recovered, authority not ready, untrusted time, fenced grant).
     */
    taskSessionReadState(actor, taskId, sessionId) {
        if (!this.isDbOpen() || !this.recovered || !this.isAuthorityReady())
            return "unavailable";
        const clock = this.trustedTime();
        if (!clock.trusted)
            return "unavailable";
        const accountId = actor.accountId;
        const nodeId = actor.nodeId;
        if (typeof accountId !== "string" || typeof nodeId !== "string")
            return "denied";
        const grant = this.grantState(accountId, nodeId);
        if (grant.state === "unavailable")
            return "unavailable";
        if (grant.state !== "granted")
            return "denied";
        const liveGrant = grant.epoch;
        if (this.getTombstone(sessionId))
            return "denied";
        const root = this.getRoot(sessionId);
        if (root && (root.withdrawn || root.expired || root.failed))
            return "denied";
        const binding = this.getBindingBySession(sessionId);
        if (!binding && !root)
            return "gone";
        const owner = this.ownerKey(actor, taskId);
        const actorDigest = taskHash(actor);
        const matches = (row) => row.owner === owner && row.actor === actorDigest && row.account_id === accountId && row.node_id === nodeId;
        if (binding && (!matches(binding) || binding.task_id !== taskId || binding.grant_epoch !== liveGrant))
            return "denied";
        if (root && (!matches(root) || root.grant_epoch !== liveGrant || (binding && root.workspace !== binding.workspace)))
            return "denied";
        if (binding && !root && binding.created_on_host !== 1)
            return "gone";
        const latestOp = this.db.prepare("SELECT expires_at, grant_epoch, workspace, account_id, node_id FROM cordis_task_ops WHERE session_id=? AND task_id=? AND owner=? ORDER BY rowid DESC LIMIT 1").get(sessionId, taskId, owner);
        if (latestOp && (latestOp.grant_epoch !== liveGrant || latestOp.account_id !== accountId || latestOp.node_id !== nodeId))
            return "denied";
        // A resumed native session (root without a binding) is only readable through the op that resumed it.
        if (!binding && !latestOp)
            return "gone";
        const workspace = binding?.workspace ?? root.workspace;
        if (latestOp && latestOp.workspace !== workspace)
            return "denied";
        if (this.isSessionArchived(sessionId) || !this.isWorkspaceKnown(workspace) || !this.isSessionInWorkspace(workspace, sessionId))
            return "gone";
        const activity = Math.max(binding && Number.isSafeInteger(binding.expires_at) ? binding.expires_at : 0, typeof latestOp?.expires_at === "number" && Number.isSafeInteger(latestOp.expires_at) ? latestOp.expires_at : 0);
        if (activity <= 0 || clock.now >= activity + TASK_READ_WINDOW_MS)
            return "gone";
        return "readable";
    }
    /** Sessions bound for this exact actor (diagnostics & tests). */
    sessionsForActor(actor) {
        if (!this.isDbOpen())
            return [];
        const rows = this.db.prepare("SELECT session_id FROM cordis_task_bindings WHERE actor=? ORDER BY session_id")
            .all(taskHash(actor));
        return rows.map(r => r.session_id);
    }
    /** Pending unconfirmed withdrawal session IDs (diagnostics & tests). */
    pendingWithdrawalSessions() {
        return [...this.pendingWithdrawals].sort();
    }
    /** T4: managed roots whose needed stop was not delivered, oldest first (diagnostics & tests). */
    stopUndeliveredRecords() {
        return [...this.stopUndelivered.values()].sort((a, b) => a.firstAt - b.firstAt || a.sessionId.localeCompare(b.sessionId))
            .map(record => ({ ...record, commandIds: [...record.commandIds] }));
    }
    /** Roots recovery skipped (`no-persistence`, `already-owned`) and keeps retrying (diagnostics & tests). */
    unrecoveredRootSessions() {
        return [...this.unrecoveredRoots].sort();
    }
    /** Persisted P5 claim rows, oldest first (diagnostics & tests). Empty when claims are not configured. */
    resourceClaimRecords() {
        if (!this.options.resourceClaims || !this.isDbOpen())
            return [];
        const rows = this.db.prepare("SELECT * FROM cordis_task_claims ORDER BY rowid").all();
        return rows.map(row => {
            const handle = this.claimHandle(row);
            return {
                commandId: String(row.command_id),
                requestId: String(row.request_id),
                sessionId: String(row.session_id),
                state: row.state,
                releasable: row.releasable === 1,
                ...(handle ? { claimId: handle.claimId } : {}),
                ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
            };
        });
    }
    /** Active monotonic execution lease count (diagnostics & tests). */
    get activeLeaseCount() {
        return this.leases.size;
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.disposeQuestionGuard?.();
        clearInterval(this.renewTimer);
        this.renewTimer = undefined;
        clearInterval(this.retryTimer);
        this.retryTimer = undefined;
        for (const { timer } of this.leases.values())
            clearTimeout(timer);
        this.leases.clear();
        for (const controller of this.inFlightSubmits.values())
            controller.abort(new BridgeError("permission/denied"));
        this.inFlightSubmits.clear();
        if (this.db.isOpen)
            this.db.close();
    }
}
