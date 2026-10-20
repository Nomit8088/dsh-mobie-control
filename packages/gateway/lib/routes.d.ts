import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
import { RateLimiter } from "./rate-limit.ts";
export interface ChallengeEntry {
    nonce: string;
    deviceId: string;
    expiresAt: number;
}
export declare class HttpHandler {
    private readonly challenges;
    private readonly db;
    private readonly router;
    private readonly gatewayId;
    private readonly sessionTtlMs;
    private readonly challengeTtlMs;
    private readonly limiter;
    constructor(db: GatewayDb, router: GatewayRouter, gatewayId: string, sessionTtlMs?: number, challengeTtlMs?: number, limiter?: RateLimiter);
    sweep(now?: number): void;
    private sendJson;
    private sendError;
    private readJson;
    private rateLimit;
    handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
