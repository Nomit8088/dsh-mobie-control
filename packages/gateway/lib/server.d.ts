import { GatewayDb } from "./db.ts";
import { type GatewayTlsMaterial } from "./tls.ts";
import type { GatewayConfig } from "./types.ts";
export declare class GatewayServer {
    readonly config: Required<GatewayConfig>;
    readonly db: GatewayDb;
    readonly gatewayId: string;
    tlsMaterial: GatewayTlsMaterial;
    adminToken: string;
    private httpsServer?;
    private adminServer?;
    constructor(config: GatewayConfig);
    start(): Promise<{
        port: number;
        adminPort: number;
        spkiFingerprint: string;
        adminToken: string;
        gatewayId: string;
    }>;
    close(): Promise<void>;
}
