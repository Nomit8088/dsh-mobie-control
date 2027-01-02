/**
 * Interactive DSH terminal protocol (CET-085).
 *
 * Shared between `/mobile/v3` (exclusive host owner) and `/personal/workbench/v1`
 * (authorized personal direct sessions). Mirrors DSH 0.4.0-rc.1
 * `@deepseek-ai/dsh-api-terminal-controller` semantics while enforcing Cetus
 * frame budgets, monotonic sequence numbers, and zero-replay safety.
 */
import { BridgeError } from "./errors.js";
import { utf8 } from "./util.js";
export const CAP_TERMINAL = "terminal/v1";
export const TERMINAL_METHODS = [
    "terminal/list",
    "terminal/environment",
    "terminal/shells",
    "terminal/create",
    "terminal/rename",
    "terminal/close",
    "terminal/hand-back",
    "terminal/attach",
    "terminal/detach",
    "terminal/input",
    "terminal/resize",
];
export const TERMINAL_LIMITS = {
    maxInputBytes: 64 * 1024,
    maxBufferedBytes: 256 * 1024,
    maxSnapshotChunkChars: 192 * 1024,
    maxOutputChunkBytes: 64 * 1024,
    coalesceMs: 20,
    minCols: 2,
    maxCols: 500,
    minRows: 1,
    maxRows: 200,
    maxTitleChars: 120,
    maxTerminalsPerSession: 8,
    maxAttachmentsPerConnection: 4,
};
const TERMINAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ATTACH_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SESSION_ID_MAX_CHARS = 256;
export const TERMINAL_EVENT_TYPES = [
    "terminal/snapshot",
    "terminal/output",
    "terminal/state",
    "terminal/ack",
    "terminal/closed",
];
export function isTerminalMethod(method) {
    return TERMINAL_METHODS.includes(method);
}
export function isTerminalEventType(t) {
    return typeof t === "string" && TERMINAL_EVENT_TYPES.includes(t);
}
// ---------------------------------------------------------------------------
// Strict Argument & Payload Validators
// ---------------------------------------------------------------------------
function asRecord(value, field) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new BridgeError("protocol/args-invalid", `${field} must be an object`);
    }
    return value;
}
function assertOnlyKeys(record, allowed, label) {
    for (const key of Object.keys(record)) {
        if (!allowed.includes(key)) {
            throw new BridgeError("protocol/args-invalid", `${label} has unexpected field ${key}`);
        }
    }
}
function requireSessionId(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > SESSION_ID_MAX_CHARS || value.trim() !== value) {
        throw new BridgeError("protocol/args-invalid", "sessionId must be a valid session identifier");
    }
    return value;
}
export function isValidTerminalId(value) {
    return typeof value === "string" && TERMINAL_ID_PATTERN.test(value);
}
function requireTerminalId(value) {
    if (!isValidTerminalId(value)) {
        throw new BridgeError("protocol/args-invalid", "terminalId must match ^[A-Za-z0-9_-]{1,128}$");
    }
    return value;
}
export function isValidAttachId(value) {
    return typeof value === "string" && ATTACH_ID_PATTERN.test(value);
}
function requireAttachId(value) {
    if (!isValidAttachId(value)) {
        throw new BridgeError("protocol/args-invalid", "attachId must be a valid attachment identifier");
    }
    return value;
}
function requireSafeIntInRange(value, field, min, max) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new BridgeError("protocol/args-invalid", `${field} must be an integer between ${min} and ${max}`);
    }
    return value;
}
function requireNonNegativeInt(value, field) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new BridgeError("protocol/args-invalid", `${field} must be a non-negative integer`);
    }
    return value;
}
function requirePositiveInt(value, field) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
        throw new BridgeError("protocol/args-invalid", `${field} must be a positive integer`);
    }
    return value;
}
export function parseTerminalListArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId"], "terminal/list");
    return { sessionId: requireSessionId(rec.sessionId) };
}
export function parseTerminalEnvironmentArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId"], "terminal/environment");
    return { sessionId: requireSessionId(rec.sessionId) };
}
export function parseTerminalShellsArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId"], "terminal/shells");
    return { sessionId: requireSessionId(rec.sessionId) };
}
export function parseTerminalCreateArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId", "terminalId", "cols", "rows", "shellPath"], "terminal/create");
    const sessionId = requireSessionId(rec.sessionId);
    const terminalId = requireTerminalId(rec.terminalId);
    const cols = requireSafeIntInRange(rec.cols, "cols", TERMINAL_LIMITS.minCols, TERMINAL_LIMITS.maxCols);
    const rows = requireSafeIntInRange(rec.rows, "rows", TERMINAL_LIMITS.minRows, TERMINAL_LIMITS.maxRows);
    let shellPath;
    if (rec.shellPath !== undefined) {
        if (typeof rec.shellPath !== "string" || rec.shellPath.trim().length === 0 || rec.shellPath.length > 512) {
            throw new BridgeError("protocol/args-invalid", "shellPath must be a non-empty path string");
        }
        shellPath = rec.shellPath;
    }
    return { sessionId, terminalId, cols, rows, ...(shellPath === undefined ? {} : { shellPath }) };
}
export function parseTerminalRenameArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId", "terminalId", "title"], "terminal/rename");
    const sessionId = requireSessionId(rec.sessionId);
    const terminalId = requireTerminalId(rec.terminalId);
    if (typeof rec.title !== "string" || rec.title.trim().length === 0 || rec.title.length > TERMINAL_LIMITS.maxTitleChars) {
        throw new BridgeError("protocol/args-invalid", `title must contain 1-${TERMINAL_LIMITS.maxTitleChars} non-blank characters`);
    }
    return { sessionId, terminalId, title: rec.title.trim() };
}
export function parseTerminalCloseArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId", "terminalId"], "terminal/close");
    return { sessionId: requireSessionId(rec.sessionId), terminalId: requireTerminalId(rec.terminalId) };
}
export function parseTerminalHandBackArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId", "terminalId", "confirmed"], "terminal/hand-back");
    if (typeof rec.confirmed !== "boolean") {
        throw new BridgeError("protocol/args-invalid", "confirmed must be a boolean");
    }
    return {
        sessionId: requireSessionId(rec.sessionId),
        terminalId: requireTerminalId(rec.terminalId),
        confirmed: rec.confirmed,
    };
}
export function parseTerminalAttachArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["sessionId", "terminalId", "retain"], "terminal/attach");
    if (rec.retain !== undefined && typeof rec.retain !== "boolean") {
        throw new BridgeError("protocol/args-invalid", "retain must be a boolean");
    }
    return {
        sessionId: requireSessionId(rec.sessionId),
        terminalId: requireTerminalId(rec.terminalId),
        ...(rec.retain === undefined ? {} : { retain: rec.retain }),
    };
}
export function parseTerminalDetachArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["attachId"], "terminal/detach");
    return { attachId: requireAttachId(rec.attachId) };
}
export function parseTerminalInputArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["attachId", "sequence", "data", "typed"], "terminal/input");
    const attachId = requireAttachId(rec.attachId);
    const sequence = requirePositiveInt(rec.sequence, "sequence");
    if (typeof rec.data !== "string" || rec.data.length === 0) {
        throw new BridgeError("protocol/args-invalid", "data must be a non-empty string");
    }
    if (utf8(rec.data).length > TERMINAL_LIMITS.maxInputBytes) {
        throw new BridgeError("protocol/args-invalid", "data exceeds maxInputBytes");
    }
    if (rec.typed !== undefined && typeof rec.typed !== "boolean") {
        throw new BridgeError("protocol/args-invalid", "typed must be a boolean");
    }
    return {
        attachId,
        sequence,
        data: rec.data,
        ...(rec.typed === undefined ? {} : { typed: rec.typed }),
    };
}
export function parseTerminalResizeArgs(args) {
    const rec = asRecord(args, "args");
    assertOnlyKeys(rec, ["attachId", "sequence", "cols", "rows"], "terminal/resize");
    return {
        attachId: requireAttachId(rec.attachId),
        sequence: requirePositiveInt(rec.sequence, "sequence"),
        cols: requireSafeIntInRange(rec.cols, "cols", TERMINAL_LIMITS.minCols, TERMINAL_LIMITS.maxCols),
        rows: requireSafeIntInRange(rec.rows, "rows", TERMINAL_LIMITS.minRows, TERMINAL_LIMITS.maxRows),
    };
}
// ---------------------------------------------------------------------------
// Response & Event Parsers (Client-side & Bridge-side verification)
// ---------------------------------------------------------------------------
export function parseTerminalShellInfo(value) {
    const rec = asRecord(value, "shell");
    if (typeof rec.path !== "string" || !rec.path || typeof rec.name !== "string" || !rec.name || !Array.isArray(rec.args) || !rec.args.every(a => typeof a === "string")) {
        throw new BridgeError("protocol/bad-frame", "invalid terminal shell info");
    }
    return { path: rec.path, name: rec.name, args: [...rec.args] };
}
export function parseTerminalEnvironmentValue(value) {
    const rec = asRecord(value, "environment");
    if (typeof rec.cwd !== "string")
        throw new BridgeError("protocol/bad-frame", "invalid terminal environment cwd");
    return {
        cwd: rec.cwd,
        maxInputBytes: requirePositiveInt(rec.maxInputBytes, "maxInputBytes"),
        maxBufferedBytes: requirePositiveInt(rec.maxBufferedBytes, "maxBufferedBytes"),
        maxCols: requireSafeIntInRange(rec.maxCols, "maxCols", TERMINAL_LIMITS.minCols, 2000),
        maxRows: requireSafeIntInRange(rec.maxRows, "maxRows", TERMINAL_LIMITS.minRows, 2000),
        scrollback: requireNonNegativeInt(rec.scrollback, "scrollback"),
    };
}
export function parseTerminalSummary(value) {
    const rec = asRecord(value, "terminal");
    const id = requireTerminalId(rec.id);
    if (typeof rec.title !== "string" || !rec.title)
        throw new BridgeError("protocol/bad-frame", "invalid terminal title");
    const shell = parseTerminalShellInfo(rec.shell);
    if (typeof rec.cwd !== "string")
        throw new BridgeError("protocol/bad-frame", "invalid terminal cwd");
    const cols = requireSafeIntInRange(rec.cols, "cols", TERMINAL_LIMITS.minCols, 2000);
    const rows = requireSafeIntInRange(rec.rows, "rows", TERMINAL_LIMITS.minRows, 2000);
    if (rec.state !== "running" && rec.state !== "exited" && rec.state !== "failed") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal state");
    }
    if (rec.exitCode !== null && (typeof rec.exitCode !== "number" || !Number.isSafeInteger(rec.exitCode))) {
        throw new BridgeError("protocol/bad-frame", "invalid terminal exitCode");
    }
    if (rec.origin !== "user" && rec.origin !== "agent") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal origin");
    }
    if (rec.control !== "user" && rec.control !== "agent") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal control");
    }
    if (rec.error !== undefined && typeof rec.error !== "string") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal error");
    }
    if (rec.agentReleased !== undefined && typeof rec.agentReleased !== "boolean") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal agentReleased");
    }
    if (rec.sandboxMode !== undefined && rec.sandboxMode !== "read-only" && rec.sandboxMode !== "workspace-write" && rec.sandboxMode !== "danger-full-access") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal sandboxMode");
    }
    return {
        id,
        title: rec.title,
        shell,
        cwd: rec.cwd,
        cols,
        rows,
        state: rec.state,
        exitCode: rec.exitCode,
        ...(rec.error === undefined ? {} : { error: rec.error }),
        origin: rec.origin,
        control: rec.control,
        ...(rec.agentReleased === undefined ? {} : { agentReleased: rec.agentReleased }),
        ...(rec.sandboxMode === undefined ? {} : { sandboxMode: rec.sandboxMode }),
    };
}
export function parseTerminalListValue(value) {
    const rec = asRecord(value, "terminal/list");
    if (!Array.isArray(rec.items))
        throw new BridgeError("protocol/bad-frame", "terminal/list items must be an array");
    return {
        items: rec.items.map(parseTerminalSummary),
        ...(rec.environment === undefined ? {} : { environment: parseTerminalEnvironmentValue(rec.environment) }),
    };
}
export function parseTerminalShellsValue(value) {
    const rec = asRecord(value, "terminal/shells");
    if (!Array.isArray(rec.shells))
        throw new BridgeError("protocol/bad-frame", "terminal/shells shells must be an array");
    return { shells: rec.shells.map(parseTerminalShellInfo) };
}
export function parseTerminalCreateValue(value) {
    const rec = asRecord(value, "terminal/create");
    return { terminal: parseTerminalSummary(rec.terminal) };
}
export function parseTerminalHandBackValue(value) {
    const rec = asRecord(value, "terminal/hand-back");
    if (rec.outcome !== "returned" && rec.outcome !== "needs-confirmation" && rec.outcome !== "unavailable") {
        throw new BridgeError("protocol/bad-frame", "invalid terminal hand-back outcome");
    }
    return { outcome: rec.outcome };
}
export function parseTerminalAttachValue(value) {
    const rec = asRecord(value, "terminal/attach");
    if (typeof rec.writable !== "boolean")
        throw new BridgeError("protocol/bad-frame", "invalid terminal attach writable");
    return {
        attachId: requireAttachId(rec.attachId),
        terminal: parseTerminalSummary(rec.terminal),
        writable: rec.writable,
    };
}
export function parseTerminalEventFrame(value) {
    const rec = asRecord(value, "terminal event");
    const t = rec.t;
    if (!isTerminalEventType(t))
        throw new BridgeError("protocol/bad-frame", "unknown terminal event type");
    const attachId = requireAttachId(rec.attachId);
    switch (t) {
        case "terminal/snapshot": {
            if (typeof rec.screen !== "string" || typeof rec.writable !== "boolean") {
                throw new BridgeError("protocol/bad-frame", "invalid terminal/snapshot frame");
            }
            const chunkCount = requirePositiveInt(rec.chunkCount, "chunkCount");
            const chunkIndex = requireNonNegativeInt(rec.chunkIndex, "chunkIndex");
            if (chunkIndex >= chunkCount)
                throw new BridgeError("protocol/bad-frame", "chunkIndex out of bounds");
            return {
                t,
                attachId,
                sequence: requireNonNegativeInt(rec.sequence, "sequence"),
                screen: rec.screen,
                chunkIndex,
                chunkCount,
                terminal: parseTerminalSummary(rec.terminal),
                writable: rec.writable,
            };
        }
        case "terminal/output": {
            if (typeof rec.data !== "string")
                throw new BridgeError("protocol/bad-frame", "invalid terminal/output data");
            return { t, attachId, sequence: requirePositiveInt(rec.sequence, "sequence"), data: rec.data };
        }
        case "terminal/state": {
            if (typeof rec.writable !== "boolean")
                throw new BridgeError("protocol/bad-frame", "invalid terminal/state writable");
            return { t, attachId, terminal: parseTerminalSummary(rec.terminal), writable: rec.writable };
        }
        case "terminal/ack": {
            if (rec.refusal !== undefined && rec.refusal !== "read-only" && rec.refusal !== "not-running") {
                throw new BridgeError("protocol/bad-frame", "invalid terminal/ack refusal");
            }
            return {
                t,
                attachId,
                sequence: requirePositiveInt(rec.sequence, "sequence"),
                ...(rec.refusal === undefined ? {} : { refusal: rec.refusal }),
            };
        }
        case "terminal/closed": {
            if (rec.reason !== "detached"
                && rec.reason !== "exited"
                && rec.reason !== "closed"
                && rec.reason !== "revoked"
                && rec.reason !== "overflow"
                && rec.reason !== "error") {
                throw new BridgeError("protocol/bad-frame", "invalid terminal/closed reason");
            }
            if (rec.message !== undefined && typeof rec.message !== "string") {
                throw new BridgeError("protocol/bad-frame", "invalid terminal/closed message");
            }
            return {
                t,
                attachId,
                reason: rec.reason,
                ...(rec.message === undefined ? {} : { message: rec.message }),
            };
        }
    }
}
/**
 * Split a serialized screen string into safe chunks that never split UTF-16
 * surrogate pairs, staying under {@link TERMINAL_LIMITS.maxSnapshotChunkChars}.
 */
export function chunkTerminalScreen(screen, maxChars = TERMINAL_LIMITS.maxSnapshotChunkChars) {
    const limit = Math.max(1024, Math.floor(maxChars));
    if (screen.length <= limit)
        return [screen];
    const chunks = [];
    let offset = 0;
    while (offset < screen.length) {
        let end = Math.min(screen.length, offset + limit);
        if (end < screen.length) {
            const code = screen.charCodeAt(end - 1);
            // Do not split a UTF-16 surrogate pair across chunks.
            if (code >= 0xd800 && code <= 0xdbff)
                end -= 1;
        }
        chunks.push(screen.slice(offset, end));
        offset = end;
    }
    return chunks;
}
