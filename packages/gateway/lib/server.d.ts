import { GatewayDb } from "./db.ts";
import { GatewayRouter } from "./router.ts";
import { type GatewayTlsMaterial } from "./tls.ts";
import type { GatewayConfig } from "./types.ts";
export declare class GatewayServer {
    readonly config: Required<GatewayConfig>;
    readonly db: GatewayDb;
    readonly router: GatewayRouter;
    readonly gatewayId: string;
    tlsMaterial: GatewayTlsMaterial;
    adminToken: string;
    workerCredential: string;
    private httpHandler?;
    private httpsServer?;
    private adminServer?;
    private uplinkWss?;
    private connectWss?;
    private maintenanceTimer?;
    private revalidateTimer?;
    constructor(config: GatewayConfig);
    start(): Promise<{
        port: number;
        adminPort: number;
        spkiFingerprint: string;
        adminToken: string;
        workerCredential: string;
        gatewayId: string;
    }>;
    close(): Promise<void>;
}
