/**
 * In-memory per-key token bucket used for Gateway public endpoints.
 * Default: 5 hits / 60s (docs/archive/design/security-v1-draft.md T3 / E7).
 */
export class RateLimiter {
    hits = new Map();
    max;
    windowMs;
    constructor(max, windowMs) {
        this.max = max;
        this.windowMs = windowMs;
    }
    allow(key, now = Date.now()) {
        const fresh = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
        if (fresh.length >= this.max) {
            this.hits.set(key, fresh);
            return false;
        }
        fresh.push(now);
        this.hits.set(key, fresh);
        return true;
    }
    sweep(now = Date.now()) {
        for (const [key, arr] of this.hits) {
            const fresh = arr.filter((at) => now - at < this.windowMs);
            if (fresh.length === 0)
                this.hits.delete(key);
            else
                this.hits.set(key, fresh);
        }
    }
}
export function clientIp(req) {
    return req.socket?.remoteAddress ?? "unknown";
}
