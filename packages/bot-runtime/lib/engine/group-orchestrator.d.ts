import { type BotGroupActiveChain, type BotGroupConfirmArgs, type BotGroupPushFrame, type BotGroupRecord, type BotGroupSendArgs, type BotGroupSendResult, type BotPendingConfirmation } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession, BotSessionActor } from "../admission.ts";
import type { BotGroupStore } from "../group-store.ts";
import type { BotAccessRequirement, BotEngine, BotSendTurnInput } from "./types.ts";
export interface GroupExecutionPrivacy {
    readonly personalMemory: boolean;
    readonly personalInstructions: boolean;
    readonly privateConnectors: boolean;
    readonly dshDispatch: boolean;
    readonly computer: boolean;
    readonly browser: boolean;
    readonly privateSkills: boolean;
    readonly quotaAccountId: string;
}
/**
 * Both single-account and multi-account groups default to strict bidirectional context isolation
 * from private chats: personal memory and personal instructions/persona are disabled by default.
 * Shared groups always charge the triggering account and use only the public tool and memory scope.
 */
export declare function resolveGroupExecutionPrivacy(group: Pick<BotGroupRecord, "visibilityMode" | "quotaMode" | "ownerAccountId">, triggerAccountId: string, speakerBotId: string): GroupExecutionPrivacy;
export interface GroupRouteBot {
    readonly botId: string;
    readonly name: string;
    readonly persona?: string;
    readonly specialty?: string;
    readonly capabilities?: readonly string[];
}
export declare function planGroupSpeakers(input: {
    readonly group: Pick<BotGroupRecord, "routingMode" | "maxChainReplies">;
    readonly bots: readonly GroupRouteBot[];
    readonly mentions?: readonly string[];
    readonly text: string;
    readonly recentContext?: string;
}): readonly string[];
export interface GroupSpeakerAccess extends GroupRouteBot {
    readonly actor: BotSessionActor;
    readonly avatar?: string;
}
type TurnTools = Pick<BotSendTurnInput, "google" | "cli" | "mail" | "listUserMcpServers" | "loadUserMcpTools" | "appConnectorActor" | "connectorStatuses" | "dshSession" | "skillPermissionContext">;
interface GroupOrchestratorOptions {
    readonly store: BotGroupStore;
    readonly engine: BotEngine;
    readonly now: () => number;
    readonly hotWindowTokens: number;
    readonly hotMaxMessages: number;
    readonly memoryBudgetTokens: number;
    readonly memoryRecallTopK: number;
    readonly assertAnchor: (anchor: BotAuthenticatedSession) => void;
    readonly assertGroupAccess: (viewer: BotAuthenticatedSession, group: BotGroupRecord) => void;
    readonly resolveSpeaker: (anchor: BotAuthenticatedSession, group: BotGroupRecord, botId: string) => GroupSpeakerAccess | null;
    readonly assertSpeaker: (speaker: GroupSpeakerAccess, require?: BotAccessRequirement) => void;
    readonly routingCapabilities: (speaker: GroupSpeakerAccess) => Promise<readonly string[]>;
    readonly turnTools: (speaker: GroupSpeakerAccess, signal: AbortSignal, assertAccess: NonNullable<BotSendTurnInput["assertAccess"]>) => Promise<TurnTools>;
    readonly confirmationVisible: (actor: BotSessionActor, confirmation: BotPendingConfirmation) => boolean;
    readonly broadcast: (group: BotGroupRecord, frame: BotGroupPushFrame) => void;
}
export declare class GroupOrchestrator {
    #private;
    private readonly options;
    constructor(options: GroupOrchestratorOptions);
    get hasActiveChain(): boolean;
    start(anchor: BotAuthenticatedSession, group: BotGroupRecord, args: BotGroupSendArgs, senderName: string): BotGroupSendResult;
    snapshot(groupId: string, viewer: BotAuthenticatedSession): BotGroupActiveChain | null;
    isRunning(groupId: string): boolean;
    cancel(groupId: string, chainId: string, callerAccountId?: string): boolean;
    private cancelChain;
    respondConfirmation(group: BotGroupRecord, viewer: BotAuthenticatedSession, args: BotGroupConfirmArgs): Promise<void>;
    enforcePolicy(groupId?: string): void;
    invalidateAccountTools(accountIds: ReadonlySet<string>): void;
    retireBot(botId: string, accountId: string): void;
    close(): Promise<void>;
    private emit;
    private checkChain;
    private checkChainAccess;
    private matchesSharedChain;
    private checkMember;
    private checkTurn;
    private run;
    private runSpeaker;
    private prepareGroupContext;
}
export {};
