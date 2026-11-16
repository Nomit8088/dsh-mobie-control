import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import type { UpdatesAdmin } from "./update-admin.ts";
export declare class AdminHandler {
    private readonly db;
    private readonly adminToken;
    private readonly gatewayId;
    private readonly updates?;
    private readonly updatesEnabled;
    constructor(db: GatewayDb, adminToken: string, gatewayId: string, updates?: UpdatesAdmin, updatesEnabled?: boolean);
    private sendJson;
    private sendError;
    handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
