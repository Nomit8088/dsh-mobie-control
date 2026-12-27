/**
 * Frame-budget trimming, leaf clipping, idempotency hash material, and timeout helpers
 * extracted from sessions.ts.
 */
import { BridgeError, encodeFrame, utf8, } from "@dsh-mobile/protocol";
export const BUDGET_FRAME_ID = "c_1_0123456789ab";
export function requestSignal(ms) {
    return AbortSignal.timeout(ms);
}
export function truncateEventLeaves(event, maxString = 128 * 1024) {
    let truncated = false;
    const visit = (value) => {
        if (typeof value === "string") {
            if (value.length > maxString) {
                truncated = true;
                return value.slice(0, maxString) + "…[truncated]";
            }
            return value;
        }
        if (Array.isArray(value))
            return value.map(visit);
        if (typeof value === "object" && value !== null) {
            const out = {};
            for (const [key, child] of Object.entries(value))
                out[key] = visit(child);
            return out;
        }
        return value;
    };
    return { event: visit(event), truncated };
}
export function byteLength(value) {
    return utf8(JSON.stringify(value)).length;
}
export function promptHashMaterial(content) {
    return content.map((part) => {
        if (part.type === "text")
            return { type: "text", text: part.text };
        if (part.type === "file")
            return { type: "file", receiptId: part.receiptId };
        return {
            type: "image",
            mediaType: part.mediaType,
            ...(part.name === undefined ? {} : { name: part.name }),
            dataLength: part.data.length,
        };
    });
}
function subscribeFrameBytes(subId, snapshot) {
    return byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: { subId, snapshot } });
}
function clipRecordTo(record, maxBytes, originalBytes) {
    if (byteLength(record) <= maxBytes)
        return record;
    const build = (maxString) => {
        const { event, truncated } = truncateEventLeaves(record.event, maxString);
        if (!truncated && byteLength({ ...record, event }) <= maxBytes)
            return record;
        return { ...record, event, truncated: true, originalBytes };
    };
    let low = 0;
    let high = 128 * 1024;
    let best = build(0);
    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const probe = build(mid);
        if (byteLength(probe) <= maxBytes) {
            best = probe;
            low = mid + 1;
        }
        else {
            high = mid - 1;
        }
    }
    return best;
}
export function fitSnapshotToBudget(subId, snapshot, budget, log) {
    const sizeOf = (records) => subscribeFrameBytes(subId, { ...snapshot, records });
    if (sizeOf(snapshot.records) <= budget)
        return snapshot;
    const originalBytes = snapshot.records.map((record) => byteLength(record));
    const clipped = snapshot.records.map((record, index) => {
        const { event, truncated } = truncateEventLeaves(record.event);
        if (!truncated)
            return record;
        return { ...record, event, truncated: true, originalBytes: originalBytes[index] };
    });
    if (sizeOf(clipped) <= budget) {
        log?.("warn", "session snapshot long leaves clipped to fit " + budget + " bytes (all records kept)");
        return { ...snapshot, records: clipped };
    }
    let start = clipped.length - 1;
    let selected = [clipped[start]];
    while (start > 0) {
        const next = [clipped[start - 1], ...selected];
        if (sizeOf(next) > budget)
            break;
        selected = next;
        start -= 1;
    }
    if (sizeOf(selected) > budget) {
        const envelope = sizeOf([]);
        const room = Math.max(1, Math.floor((budget - envelope) / Math.max(1, selected.length)));
        selected = selected.map((record, index) => clipRecordTo(record, room, originalBytes[start + index] ?? byteLength(record)));
        log?.("warn", "session snapshot newest record(s) clipped hard to fit " + budget + " bytes");
    }
    const dropped = selected.length < snapshot.records.length;
    if (sizeOf(selected) > budget) {
        log?.("error", "session snapshot cannot fit " + budget + " bytes even after clipping; serving an empty window so the phone can page via session/history");
        return { ...snapshot, records: [], hasMore: true };
    }
    const result = { ...snapshot, records: selected, hasMore: snapshot.hasMore || dropped };
    if (dropped) {
        log?.("warn", "session snapshot window trimmed to " + selected.length + "/" + snapshot.records.length + " records (" + sizeOf(selected) + "B, budget " + budget + "B); the phone pages the rest via session/history");
    }
    return result;
}
export function fitPageToBudget(records, budget) {
    const sizeOf = (candidate) => byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: { records: candidate, hasMore: true } });
    if (sizeOf(records) <= budget)
        return records;
    const clipped = records.map((record) => {
        const { event, truncated } = truncateEventLeaves(record.event);
        if (!truncated)
            return record;
        return { ...record, event, truncated: true, originalBytes: byteLength(record) };
    });
    if (sizeOf(clipped) <= budget)
        return clipped;
    let start = clipped.length - 1;
    while (start > 0 && sizeOf(clipped.slice(start - 1)) <= budget)
        start -= 1;
    const kept = clipped.slice(start);
    if (sizeOf(kept) <= budget)
        return kept;
    const room = Math.max(1, budget - sizeOf([]));
    return [clipRecordTo(kept[0], room, byteLength(kept[0]))];
}
/** Bound the caller even when a host read ignores cooperative cancellation. */
export async function withTimeout(promise, ms, label, abort = new AbortController()) {
    const { signal } = abort;
    const timer = setTimeout(() => abort.abort(new BridgeError("internal/upstream-timeout", label)), ms);
    let cancel;
    const cancelled = new Promise((_, reject) => {
        cancel = () => reject(signal.reason);
        if (signal.aborted)
            cancel();
        else
            signal.addEventListener("abort", cancel, { once: true });
    });
    try {
        return await Promise.race([promise, cancelled]);
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
    }
}
export function measureOutboundFrameBytes(frame) {
    return utf8(encodeFrame(frame)).length;
}
