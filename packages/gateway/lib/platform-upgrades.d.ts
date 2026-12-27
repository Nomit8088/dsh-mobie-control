import { type ConsoleContext } from './platform-console.ts';
import type { UpgradeOperation, UpgradeSnapshot } from './platform-upgrade-ledger.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';
import type { TrustStatus } from './trust-authority.ts';
type Product = 'bridge' | 'bot-runtime';
export declare function queryUpgrades(items: PlatformVersionInventoryItem[], catalog: PlatformReleaseCatalog | undefined, trust: TrustStatus | undefined, now: number, ledger?: UpgradeSnapshot): {
    now: number;
    catalogAvailable: boolean;
    agents: import("./platform-upgrade-ledger.ts").UpgradeAgent[];
    operations: UpgradeOperation[];
    app: {
        live: {
            releaseId: string;
            version: string;
            versionCode: number | null;
            validatedAt: number | null;
            expiresAt: number | null;
            compatibility: import("./platform-release-contract.ts").ReleaseCompatibility;
            artifacts: {
                target: string;
                reference: string;
                sha256: string;
            }[];
        } | null;
        frozen: boolean;
        pendingId: string | null;
        distribution: {
            latest: number;
            behind: number;
            offline: number;
            unreported: number;
            unknown: number;
        };
        drafts: {
            releaseId: string;
            version: string;
            versionCode: number | null;
            validatedAt: number | null;
            expiresAt: number | null;
            compatibility: import("./platform-release-contract.ts").ReleaseCompatibility;
            artifacts: {
                target: string;
                reference: string;
                sha256: string;
            }[];
        }[];
        operations: {
            operationId: string;
            releaseId: string;
            action: "publish" | "withdraw";
            phase: import("./platform-release-contract.ts").ReleaseOperationPhase;
            createdAt: number;
        }[];
    };
    bridge: {
        product: Product;
        frozen: boolean;
        pendingId: string | null;
        candidate: {
            signature: "expired" | "missing" | "invalid" | "verified" | "unconfigured" | null;
            digest: boolean;
            releaseId: string;
            version: string;
            versionCode: number | null;
            validatedAt: number | null;
            expiresAt: number | null;
            compatibility: import("./platform-release-contract.ts").ReleaseCompatibility;
            artifacts: {
                target: string;
                reference: string;
                sha256: string;
            }[];
        } | null;
        instances: {
            hostId: string | null;
            nodeId: string | null;
            version: string | null;
            dshVersion: string | null;
            versionStatus: "unknown" | "newer" | "same" | "older";
            hostContact: "online" | "offline" | "unobserved" | null;
            lastSeenAt: number | null;
            authorized: boolean | null;
            observedAt: number | null;
            lastReportedAt: number | null;
            observation: import("@dsh-mobile/protocol").UpgradeObservation | null;
            missingUpgradeCapabilities: ("upgrade/v1/drain" | "upgrade/v1/bridge-supervisor" | "upgrade/v1/bot-host-agent")[] | null;
            missingCapabilities: string[] | null;
            checks: Record<string, "unknown" | "passed" | "incompatible">;
        }[];
    };
    botRuntime: {
        product: Product;
        frozen: boolean;
        pendingId: string | null;
        candidate: {
            signature: "expired" | "missing" | "invalid" | "verified" | "unconfigured" | null;
            digest: boolean;
            releaseId: string;
            version: string;
            versionCode: number | null;
            validatedAt: number | null;
            expiresAt: number | null;
            compatibility: import("./platform-release-contract.ts").ReleaseCompatibility;
            artifacts: {
                target: string;
                reference: string;
                sha256: string;
            }[];
        } | null;
        instances: {
            hostId: string | null;
            nodeId: string | null;
            version: string | null;
            dshVersion: string | null;
            versionStatus: "unknown" | "newer" | "same" | "older";
            hostContact: "online" | "offline" | "unobserved" | null;
            lastSeenAt: number | null;
            authorized: boolean | null;
            observedAt: number | null;
            lastReportedAt: number | null;
            observation: import("@dsh-mobile/protocol").UpgradeObservation | null;
            missingUpgradeCapabilities: ("upgrade/v1/drain" | "upgrade/v1/bridge-supervisor" | "upgrade/v1/bot-host-agent")[] | null;
            missingCapabilities: string[] | null;
            checks: Record<string, "unknown" | "passed" | "incompatible">;
        }[];
    };
    gateway: {
        version: string;
        trust: {
            status: import("@dsh-mobile/protocol").TrustHealthLevel;
            reason: import("@dsh-mobile/protocol").TrustImpactReason;
            timeToImpactMs: number;
        } | null;
    };
};
type Snapshot = ReturnType<typeof queryUpgrades>;
export declare function consoleUpgrades(context: ConsoleContext, snapshot: Snapshot): string;
export {};
