import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import { RateLimiter } from "./rate-limit.ts";
export interface UpdateRoutesOptions {
    /** Directory holding `manifest` and the APK artifacts (default `<dataDir>/updates`). */
    updatesDir: string;
    db: GatewayDb;
    limiter?: RateLimiter;
}
export declare class UpdateRoutes {
    private readonly updatesDir;
    private readonly db;
    private readonly limiter;
    constructor(options: UpdateRoutesOptions);
    /**
     * Returns true when this handler produced the response.
     * `pathname` must already be the URL path (no query).
     */
    handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean>;
    private sendFile;
    private json;
}
