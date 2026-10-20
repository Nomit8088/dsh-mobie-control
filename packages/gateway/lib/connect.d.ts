import type { WebSocket } from "ws";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
export declare class ConnectHandler {
    private readonly db;
    private readonly router;
    private readonly gatewayId;
    private readonly challengeTtlMs;
    constructor(db: GatewayDb, router: GatewayRouter, gatewayId: string, challengeTtlMs?: number);
    handleConnection(ws: WebSocket): void;
}
