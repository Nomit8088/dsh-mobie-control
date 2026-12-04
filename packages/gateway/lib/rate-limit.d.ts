/**
 * In-memory per-key token bucket used for Gateway public endpoints.
 * The caller supplies the request budget and sliding time window.
 */
export declare class RateLimiter {
    private readonly hits;
    private readonly max;
    private readonly windowMs;
    constructor(max: number, windowMs: number);
    allow(key: string, now?: number, admit?: () => boolean): boolean;
    sweep(now?: number): void;
}
export declare function clientIp(req: {
    socket?: {
        remoteAddress?: string | null;
    };
}): string;
