import type { WebSocket } from "ws";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
export declare class UplinkHandler {
    private readonly db;
    private readonly router;
    private readonly gatewayId;
    private readonly workerCredentialHash;
    constructor(db: GatewayDb, router: GatewayRouter, gatewayId: string, workerCredential: string);
    handleConnection(ws: WebSocket): void;
}
