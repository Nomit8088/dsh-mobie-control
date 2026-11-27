/**
 * Session list projection, container ordering, summary mapping, and search cursor helpers
 * extracted from sessions.ts to keep SessionService focused on orchestration and streams.
 */
import { createHash } from "node:crypto";
import { BridgeError, isPlatformSessionId, } from "@dsh-mobile/protocol";
export const RAW_LIST_TTL_MS = 30_000;
export const MAX_RAW_LIST_CACHE_ROWS = 20_000;
export const LIST_SNAPSHOT_TTL_MS = 60_000;
export const MAX_LIST_SNAPSHOTS = 32;
const KNOWN_SESSION_CODES = new Set([
    "session/not-found",
    "session/agent-busy",
    "session/attachment-invalid",
    "session/create-failed",
    "session/fork-failed",
    "session/rename-failed",
    "session/stop-failed",
    "session/history-unavailable",
    "session/projection-unsupported",
    "session/queue-item-not-found",
    "session/steer-unavailable",
]);
const DETAILED_SESSION_CODES = new Set([
    "session/queue-item-not-found",
    "session/steer-unavailable",
]);
export function asDetails(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
export function mapUpstreamError(error) {
    if (error instanceof BridgeError)
        return error;
    const candidate = error;
    const message = typeof candidate?.message === "string" ? candidate.message : String(error);
    if (candidate?.name === "ApiSessionNotFound")
        return new BridgeError("session/not-found", message);
    if (typeof candidate?.code === "string") {
        if (KNOWN_SESSION_CODES.has(candidate.code)) {
            return DETAILED_SESSION_CODES.has(candidate.code)
                ? new BridgeError(candidate.code, message, asDetails(candidate.details))
                : new BridgeError(candidate.code, message);
        }
        if (candidate.code === "session/writer-held")
            return new BridgeError("session/agent-busy", message);
        if (candidate.code.startsWith("session/"))
            return new BridgeError("internal/upstream-error", candidate.code + ": " + message);
    }
    return new BridgeError("internal/upstream-error", message);
}
export function mapCreateError(error) {
    const candidate = error;
    const message = typeof candidate?.message === "string" ? candidate.message : String(error);
    switch (candidate?.code) {
        case "workspace/not-found":
            return new BridgeError("workspace/not-found", message, asDetails(candidate.details));
        case "session/workspace-attach-failed":
            return new BridgeError("workspace/attach-failed", message, asDetails(candidate.details));
        case "gateway/bad-request":
            return new BridgeError("protocol/args-invalid", message);
        default:
            return mapUpstreamError(error);
    }
}
const hostCreationCandidates = new WeakMap();
export function hostCreationErrorSessionId(error) {
    return error && typeof error === "object" ? hostCreationCandidates.get(error) ?? null : null;
}
export function scopedCreationError(error, mapped) {
    const failure = asDetails(error);
    if (failure?.code !== "session/workspace-attach-failed")
        return mapped;
    const sessionId = asDetails(failure.details)?.sessionId;
    const sanitized = new BridgeError("workspace/attach-failed");
    if (isPlatformSessionId(sessionId))
        hostCreationCandidates.set(sanitized, sessionId);
    return sanitized;
}
export function boundSummary(item) {
    return {
        ...item,
        ...(item.title === undefined ? {} : { title: item.title.slice(0, 2048) }),
        ...(item.cwd === undefined ? {} : { cwd: item.cwd.slice(0, 4096) }),
        ...(item.projections === undefined ? {} : { projections: { ...item.projections, values: { title: item.title?.slice(0, 2048) } } }),
    };
}
export function mapSessionSummary(row, workspaceId) {
    const rawProjections = row.projections;
    const title = rawProjections?.values?.title;
    const projections = rawProjections === undefined
        ? undefined
        : {
            kind: rawProjections.kind === "sequenced" ? "sequenced" : "cached",
            asOfSeq: typeof rawProjections.asOfSeq === "number" ? rawProjections.asOfSeq : 0,
            values: typeof title === "string" ? { title } : {},
        };
    return {
        sessionId: String(row.sessionId),
        ...(typeof title === "string" ? { title } : {}),
        ...(typeof row.running === "boolean" ? { running: row.running } : {}),
        ...(typeof row.blank === "boolean" ? { blank: row.blank } : {}),
        ...(typeof row.updatedAt === "number" ? { updatedAt: row.updatedAt } : {}),
        ...(typeof row.parentSessionId === "string" ? { parentSessionId: row.parentSessionId } : {}),
        ...(row.origin === undefined ? {} : { origin: row.origin }),
        ...(typeof row.cwd === "string" ? { cwd: row.cwd } : {}),
        ...(typeof row.agentAvailable === "boolean" ? { agentAvailable: row.agentAvailable } : {}),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(projections === undefined ? {} : { projections: projections }),
    };
}
export const UNGROUPED_CONTAINER_KEY = "__ungrouped__";
export function containerKeyFor(workspaceId) {
    return workspaceId ?? UNGROUPED_CONTAINER_KEY;
}
export function effectiveContainerOrder(members, saved) {
    if (saved === undefined || saved.length === 0)
        return [...members];
    const savedIds = new Set(saved);
    const remaining = new Map();
    for (const id of members)
        remaining.set(id, (remaining.get(id) ?? 0) + 1);
    const out = [];
    for (const id of members)
        if (!savedIds.has(id))
            out.push(id);
    for (const id of saved) {
        const left = remaining.get(id) ?? 0;
        if (left <= 0)
            continue;
        out.push(id);
        remaining.set(id, left - 1);
    }
    return out;
}
export function reorderContainer(members, sessionId, beforeSessionId) {
    if (beforeSessionId === sessionId)
        return [...members];
    const without = members.filter((id) => id !== sessionId);
    if (beforeSessionId === undefined)
        return [...without, sessionId];
    const index = without.indexOf(beforeSessionId);
    if (index === -1)
        return [...without, sessionId];
    return [...without.slice(0, index), sessionId, ...without.slice(index)];
}
export function projectSessionOrder(items, pinnedSessionIds, savedOrders) {
    const byId = new Map();
    for (const item of items)
        if (!byId.has(item.sessionId))
            byId.set(item.sessionId, item);
    const pinned = [];
    const placed = new Set();
    for (const sessionId of pinnedSessionIds ?? []) {
        if (placed.has(sessionId))
            continue;
        const item = byId.get(sessionId);
        if (item === undefined)
            continue;
        placed.add(sessionId);
        pinned.push(item);
    }
    const rest = items.filter((item) => !placed.has(item.sessionId));
    if (savedOrders === undefined || Object.keys(savedOrders).length === 0)
        return [...pinned, ...rest];
    const slots = new Map();
    for (let index = 0; index < rest.length; index += 1) {
        const key = containerKeyFor(rest[index].workspaceId);
        const bucket = slots.get(key);
        if (bucket === undefined)
            slots.set(key, [index]);
        else
            bucket.push(index);
    }
    const projected = [...rest];
    for (const [key, positions] of slots) {
        const saved = savedOrders[key];
        if (saved === undefined)
            continue;
        const members = positions.map((position) => rest[position]);
        const ordered = effectiveContainerOrder(members.map((item) => item.sessionId), saved);
        const pool = new Map();
        for (const item of members) {
            const bucket = pool.get(item.sessionId);
            if (bucket === undefined)
                pool.set(item.sessionId, [item]);
            else
                bucket.push(item);
        }
        for (let offset = 0; offset < ordered.length; offset += 1) {
            projected[positions[offset]] = pool.get(ordered[offset]).shift();
        }
    }
    return [...pinned, ...projected];
}
export function advanceSearchPosition(position, ids, cursor) {
    return {
        cursor,
        count: position.count + ids.length,
        digest: createHash("sha256").update(JSON.stringify([position.digest, ids])).digest("base64url"),
    };
}
export class SessionSearchCursorError extends BridgeError {
    retryable = true;
    constructor() {
        super("protocol/args-invalid", "会话搜索已变化或分页已过期，请从首页重新搜索", { restart: true });
    }
}
export class SessionListCursorError extends BridgeError {
    retryable = true;
    constructor() {
        super("protocol/args-invalid", "会话列表已变化或分页已过期，请从首页重新加载", { restart: true });
    }
}
