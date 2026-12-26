import { type MacBrowserAction } from "@dsh-mobile/protocol";
import type { ComputerBridgeServer, ComputerExecParams, ComputerObservePayload } from "../computer-bridge.ts";
import type { ResolvedBotComputerConfig } from "../config.ts";
import type { BotAccessRequirement } from "../engine/types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import { type BrowserApprovalDetails } from "./mac-browser.ts";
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
export type ComputerExecRiskLevel = "blocked" | "readonly" | "standard" | "high_risk";
export interface ComputerExecRiskResult {
    readonly level: ComputerExecRiskLevel;
    readonly rule?: string;
    readonly reason: string;
}
/**
 * Pure, deterministic 4-level risk classifier for `bot_computer_exec`:
 *  - L0 (`blocked`): hard-denied by `evaluateComputerExecPrecheck`; NEVER auto-approved, NEVER prompts.
 *  - L3 (`high_risk`): destructive, privilege/system-config, network egress, or unsafe inline shell/code; ALWAYS prompts, NEVER allows turn grant.
 *  - L1 (`readonly`): strict whitelist of read-only inspection commands without redirections/substitutions/protected paths.
 *  - L2 (`standard`): everything else (local builds, tests, git commit, etc.); may use turn grant in `smart` or auto-approve in `auto_safe`.
 */
export declare function classifyComputerExecRisk(request: ComputerExecParams, extraProtectedPaths?: readonly string[]): ComputerExecRiskResult;
export declare function sanitizeToolProgressText(raw: string, maxChars?: number): string;
export declare function formatComputerToolProgressSummary(toolName: string, phase: "started" | "completed" | "failed", args?: Record<string, unknown>, resultOrError?: unknown): string | undefined;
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
    readonly botName?: string;
    readonly computerConfig: ResolvedBotComputerConfig | null;
    readonly bridge: ComputerBridgeServer | null;
    readonly ledger: BotLedger;
    readonly supportsImages: boolean;
    readonly unattended: boolean;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly assertAccess?: (require?: BotAccessRequirement) => void;
    readonly consumeApproval?: (tool: string, callId: string | undefined, args: unknown, binding?: Record<string, unknown>) => void;
    readonly beforeBrowserAction?: (input: MacBrowserAction) => void;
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
    readonly browserApproval?: BrowserApprovalDetails;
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
