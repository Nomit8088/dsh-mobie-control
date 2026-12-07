import type { ComputerBridgeServer, ComputerExecParams, ComputerObservePayload } from "../computer-bridge.ts";
import type { ResolvedBotComputerConfig } from "../config.ts";
import type { BotAccessRequirement } from "../engine/types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import type { BotToolMap } from "./registry.ts";
export interface ComputerExecPrecheckResult {
    readonly allowed: boolean;
    readonly rule?: string;
    readonly reason?: string;
}
/**
 * Pure, deterministic pre-approval safety check for `bot_computer_exec`.
 * Mirrors M1 daemon `evaluateExecPolicy` so forbidden commands are rejected fail-closed
 * BEFORE any confirmation card is created or sent to the user's phone.
 */
export declare function evaluateComputerExecPrecheck(request: ComputerExecParams, extraProtectedPaths?: readonly string[]): ComputerExecPrecheckResult;
export interface ComputerFrameMetadata {
    readonly frameSeq: number;
    readonly width: number;
    readonly height: number;
    readonly frontmostApp: string | null;
    readonly botDisplayWindows: readonly {
        readonly app: string;
        readonly title: string;
    }[];
}
export declare function extractComputerFrameMetadata(observe: ComputerObservePayload): ComputerFrameMetadata;
export interface MountAdminComputerToolsOptions {
    readonly scope: BotActorScope;
    readonly computerConfig: ResolvedBotComputerConfig | null;
    readonly bridge: ComputerBridgeServer | null;
    readonly ledger: BotLedger;
    readonly supportsImages: boolean;
    readonly unattended: boolean;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly assertAccess?: (require?: BotAccessRequirement) => void;
    readonly onFrame: (observe: ComputerObservePayload, source: string) => void;
    readonly waitForTakeoverRelease: (signal: AbortSignal) => Promise<{
        readonly waited: boolean;
        readonly observe: ComputerObservePayload | null;
    }>;
}
export interface MountedAdminComputerTools {
    readonly tools: BotToolMap;
    readonly mounted: boolean;
    readonly visionToolsMounted: boolean;
    readonly execMounted: boolean;
}
/**
 * Single audited mount point for admin-only `bot_computer_*` tools.
 * Enforces all four hard conditions:
 *   1. `computerConfig?.enabled === true`
 *   2. `scope.accountId === computerConfig.ownerAccountId`
 *   3. `scope.permissions.computer === true`
 *   4. `!unattended`
 */
export declare function mountAdminComputerTools(options: MountAdminComputerToolsOptions): MountedAdminComputerTools;
