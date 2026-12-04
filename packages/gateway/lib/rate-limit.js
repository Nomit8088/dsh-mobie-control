/**
 * In-memory per-key token bucket used for Gateway public endpoints.
 * The caller supplies the request budget and sliding time window.
 */
export class RateLimiter {
    hits = new Map();
    max;
    windowMs;
    constructor(max, windowMs) {
        this.max = max;
        this.windowMs = windowMs;
    }
    allow(key, now = Date.now(), admit) {
        const fresh = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
        if (fresh.length >= this.max) {
            this.hits.set(key, fresh);
            return false;
        }
        if (admit && !admit())
            return false;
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
