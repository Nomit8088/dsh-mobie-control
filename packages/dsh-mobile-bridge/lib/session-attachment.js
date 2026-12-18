import { createHash } from "node:crypto";
import { BridgeError, DEFAULT_LIMITS, SESSION_ATTACHMENT_LIMITS as LIMITS, makeResOk, parseSessionAttachmentArgs } from "@dsh-mobile/protocol";
const codeOf = (error) => typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
function imageRef(value, id) {
    const ref = value;
    if (!ref || ref.attachmentId !== id || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(ref.mediaType) ||
        ![ref.bytes, ref.width, ref.height].every(n => Number.isSafeInteger(n) && n > 0))
        throw new BridgeError("session/attachment-invalid");
    if (ref.bytes > LIMITS.maxBytes || ref.width > LIMITS.maxDimension || ref.height > LIMITS.maxDimension ||
        ref.width * ref.height > LIMITS.maxPixels)
        throw new BridgeError("session/attachment-too-large");
    return ref;
}
/** A short, bounded immutable cache avoids re-reading a full host log for every
 * small wire window. Entries are scoped to the exact connection, binding,
 * generation, session and durable id; every release rechecks live authority. */
export class SessionAttachmentService {
    cache = new Map();
    pending = new Set();
    disposed = false;
    controller;
    maxFrameBytes;
    now;
    constructor(controller, maxFrameBytes = DEFAULT_LIMITS.maxFrameBytes, now = Date.now) {
        this.controller = controller;
        this.maxFrameBytes = maxFrameBytes;
        this.now = now;
    }
    get available() { return !this.disposed && typeof this.controller?.attachment === "function" && typeof this.controller.page === "function"; }
    // rc.4 reads a supplied reference without checking membership. Only trust image blocks in this session's user messages.
    async reference({ sessionId, attachmentId }, current) {
        const signal = AbortSignal.timeout(15_000);
        let beforeSeq;
        for (;;) {
            signal.throwIfAborted();
            const page = await this.controller.page({ address: { kind: "session", sessionId }, beforeSeq, maxMessages: 200 }, signal);
            current();
            for (const { event } of page.records) {
                if (event.type !== "user/message")
                    continue;
                const content = event.data?.content;
                if (!Array.isArray(content))
                    continue;
                for (const part of content) {
                    if (part?.type === "image" && part.attachment?.attachmentId === attachmentId)
                        return imageRef(part.attachment, attachmentId);
                }
            }
            if (!page.hasMore)
                throw new BridgeError("session/attachment-invalid");
            const oldest = page.records[0]?.event.seq;
            if (!Number.isSafeInteger(oldest) || oldest < 1 || (beforeSeq !== undefined && oldest >= beforeSeq))
                throw new BridgeError("session/attachment-read-failed");
            beforeSeq = oldest;
        }
    }
    key(ctx, args) {
        return JSON.stringify([ctx.connectionId, ctx.generation, ctx.scope.deviceId, ctx.scope.bindingId, args.sessionId, args.attachmentId]);
    }
    prune() {
        for (const [key, entry] of this.cache)
            if (entry.expiresAt <= this.now())
                this.cache.delete(key);
    }
    publish(key, entry) {
        this.prune();
        this.cache.delete(key);
        this.cache.set(key, entry);
        let bytes = [...this.cache.values()].reduce((sum, item) => sum + item.data.length, 0);
        while (this.cache.size > LIMITS.cacheMaxEntries || bytes > LIMITS.cacheMaxBytes) {
            const first = this.cache.keys().next().value;
            if (first === undefined)
                break;
            bytes -= this.cache.get(first).data.length;
            this.cache.delete(first);
        }
    }
    async read(ctx, input) {
        const args = parseSessionAttachmentArgs(input);
        ctx.authorize();
        if (!this.available)
            throw new BridgeError("session/attachment-unavailable");
        if (this.pending.size >= LIMITS.maxInFlight)
            throw new BridgeError("session/attachment-busy");
        const operation = { connectionId: ctx.connectionId, sessionId: args.sessionId, cancelled: false };
        this.pending.add(operation);
        const current = () => {
            ctx.authorize();
            if (this.disposed || operation.cancelled)
                throw new BridgeError("session/attachment-unavailable");
        };
        try {
            this.prune();
            const key = this.key(ctx, args);
            let image = this.cache.get(key);
            if (image === undefined) {
                let loaded;
                try {
                    const attachment = await this.reference(args, current);
                    current();
                    loaded = await this.controller.attachment({ sessionId: args.sessionId, attachmentId: args.attachmentId, attachment });
                }
                catch (error) {
                    current();
                    const code = codeOf(error);
                    if (["session/not-found", "session/attachment-invalid", "session/attachment-too-large"].includes(code))
                        throw new BridgeError(code);
                    throw new BridgeError("session/attachment-read-failed");
                }
                current();
                const ref = imageRef(loaded?.attachment, args.attachmentId);
                if (typeof loaded.data !== "string" || loaded.data.length !== Math.ceil(ref.bytes / 3) * 4 ||
                    !/^[A-Za-z0-9+/]*={0,2}$/.test(loaded.data))
                    throw new BridgeError("session/attachment-invalid");
                const data = Buffer.from(loaded.data, "base64");
                if (data.length !== ref.bytes || data.toString("base64") !== loaded.data ||
                    createHash("sha256").update(data).digest("hex") !== args.attachmentId.slice(7))
                    throw new BridgeError("session/attachment-invalid");
                image = { connectionId: ctx.connectionId, sessionId: args.sessionId, data, attachmentId: args.attachmentId, mediaType: ref.mediaType,
                    width: ref.width, height: ref.height, expiresAt: this.now() + LIMITS.cacheTtlMs };
                current();
                this.publish(key, image);
            }
            const offset = args.offset ?? 0;
            if (offset > image.data.length)
                throw new BridgeError("protocol/args-invalid", "offset exceeds image size");
            const base = { attachmentId: image.attachmentId, mediaType: image.mediaType, bytes: image.data.length, width: image.width, height: image.height, offset };
            const make = (length) => ({ ...base, length,
                data: image.data.subarray(offset, offset + length).toString("base64"), eof: offset + length === image.data.length });
            let length = Math.min(args.length ?? LIMITS.chunkBytes, image.data.length - offset);
            const size = (value) => Buffer.byteLength(JSON.stringify(makeResOk(ctx.requestId, value)));
            if (size(make(0)) >= this.maxFrameBytes)
                throw new BridgeError("transport/frame-too-large");
            let low = 0, high = length;
            while (low <= high) {
                const middle = Math.floor((low + high) / 2);
                if (size(make(middle)) <= this.maxFrameBytes) {
                    length = middle;
                    low = middle + 1;
                }
                else
                    high = middle - 1;
            }
            if (length === 0 && offset !== image.data.length)
                throw new BridgeError("transport/frame-too-large");
            current();
            return make(length);
        }
        finally {
            this.pending.delete(operation);
        }
    }
    releaseConnection(connectionId) {
        for (const [key, value] of this.cache)
            if (value.connectionId === connectionId)
                this.cache.delete(key);
        for (const item of this.pending)
            if (item.connectionId === connectionId)
                item.cancelled = true;
    }
    retireSession(connectionId, sessionId) {
        for (const [key, value] of this.cache)
            if (value.connectionId === connectionId && value.sessionId === sessionId)
                this.cache.delete(key);
        for (const item of this.pending)
            if (item.connectionId === connectionId && item.sessionId === sessionId)
                item.cancelled = true;
    }
    dispose() {
        this.disposed = true;
        this.cache.clear();
        for (const item of this.pending)
            item.cancelled = true;
    }
}
