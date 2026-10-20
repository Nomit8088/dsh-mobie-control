import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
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
    private readonly adminToken?;
    constructor(db: GatewayDb, router: GatewayRouter, gatewayId: string, sessionTtlMs?: number, challengeTtlMs?: number, adminToken?: string);
    private sendJson;
    private sendError;
    private readJson;
    private verifyAdmin;
    handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
