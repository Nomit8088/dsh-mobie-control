export declare const PLATFORM_APP_VERSION_REPORT_PATH: "/api/v1/app/version-report";
export declare const PLATFORM_BRIDGE_OBSERVATION_PATH = "/api/v1/bridge/observation";
export declare const PLATFORM_BOT_NODE_OBSERVATION_PATH = "/api/v1/bot-nodes/observation";
export declare const CAP_UPGRADE_OBSERVATION = "upgrade/v1/observation";
declare const reasons: {
    readonly bridge: readonly ["mobile-v3", "bot-v1", "bot-v2", "approval", "question", "agent", "environment-lock", "resource-claim"];
    readonly 'bot-runtime': readonly ["chat", "schedule", "obsidian-git", "browser", "computer", "task", "plan"];
};
export declare const UPGRADE_CAPABILITIES: {
    readonly bridge: readonly ["upgrade/v1/drain", "upgrade/v1/bridge-supervisor"];
    readonly 'bot-runtime': readonly ["upgrade/v1/drain", "upgrade/v1/bot-host-agent"];
};
type Product = keyof typeof reasons;
export type UpgradeBusyReason = typeof reasons[Product][number];
export type UpgradeCapability = typeof UPGRADE_CAPABILITIES[Product][number];
export interface UpgradeObservation {
    capability: typeof CAP_UPGRADE_OBSERVATION;
    actualReference: string | null;
    health: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
    busy: boolean | null;
    busyReasons: readonly UpgradeBusyReason[];
    upgradeCapabilities: readonly UpgradeCapability[];
    protocol: string;
    capabilities: readonly string[];
    databaseVersion: number | null;
}
export declare function parseUpgradeObservation(value: unknown, product: Product): UpgradeObservation | null;
/** PackageManager build values. Account and installation identity come from the proof and access token. */
export interface PlatformAppVersionReport {
    versionName: string;
    versionCode: number;
}
export declare function parsePlatformAppVersionReport(value: unknown): PlatformAppVersionReport | null;
export {};
