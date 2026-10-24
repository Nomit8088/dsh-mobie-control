import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
import type { UpdatesAdmin } from "./update-admin.ts";
export declare class AdminHandler {
    private readonly db;
    private readonly router;
    private readonly adminToken;
    private readonly gatewayId;
    private readonly updates?;
    constructor(db: GatewayDb, router: GatewayRouter, adminToken: string, gatewayId: string, updates?: UpdatesAdmin);
    private sendJson;
    private sendError;
    private readJson;
    private verifyAdmin;
    handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
