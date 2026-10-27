/**
 * In-memory per-key token bucket used for Gateway public endpoints.
 * Default: 5 hits / 60s (docs/archive/design/security-v1-draft.md T3 / E7).
 */
export declare class RateLimiter {
    private readonly hits;
    private readonly max;
    private readonly windowMs;
    constructor(max: number, windowMs: number);
    allow(key: string, now?: number): boolean;
    sweep(now?: number): void;
}
export declare function clientIp(req: {
    socket?: {
        remoteAddress?: string | null;
    };
}): string;
