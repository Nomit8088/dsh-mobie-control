import type { BotAttachmentRef, BotConnectionSearchResponse, BotConnectorHint, BotConfirmClosedReason, BotConfirmDecision, BotDeliverableSummary, BotGoogleService, OfficeCliConnector, OfficeCliService, BotHistoryArgs, BotHistoryPage, BotPendingConfirmation, BotSchedule, BotScheduleCreateArgs, BotScheduleUpdateArgs, BotTurnSource, BotTurnTerminalStatus, BotTurnUsage, BotWireError } from "@dsh-mobile/protocol";
import type { BotGoogleToolRequest } from "../google-connections.ts";
import type { BotActorScope } from "../types.ts";
export type BotScheduleInput = BotScheduleCreateArgs;
export type BotSchedulePatch = Omit<BotScheduleUpdateArgs, "scheduleId">;
export type BotStreamEvent = {
    readonly type: "started";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly model: string;
    readonly startedAt: number;
} | {
    readonly type: "delta";
    readonly turnId: string;
    readonly threadId: string;
    readonly kind: "text" | "reasoning";
    readonly delta: string;
    readonly at: number;
} | {
    readonly type: "tool_progress";
    readonly turnId: string;
    readonly threadId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
    readonly summary?: string;
    readonly deliverableIds?: readonly string[];
    readonly at: number;
} | {
    readonly type: "confirm_request";
    readonly turnId: string;
    readonly threadId: string;
    readonly confirmation: BotPendingConfirmation;
} | {
    readonly type: "confirm_closed";
    readonly confirmId: string;
    readonly turnId: string;
    readonly threadId: string;
    readonly reason: BotConfirmClosedReason;
    readonly at: number;
} | {
    readonly type: "terminal";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly status: BotTurnTerminalStatus;
    readonly text?: string;
    readonly assistantMessageId?: string;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly usage?: BotTurnUsage;
    readonly deliverables?: readonly BotDeliverableSummary[];
    readonly error?: BotWireError;
    readonly finishedAt: number;
};
export type BotTurnGitHubSearch = (query: string, signal: AbortSignal) => Promise<BotConnectionSearchResponse>;
export type BotAccessRequirement = boolean | "search" | "browser" | "schedules" | "connectors";
export interface BotSendTurnInput {
    readonly scope: BotActorScope;
    readonly turnId: string;
    readonly requestId: string;
    readonly text: string;
    readonly attachments?: readonly BotAttachmentRef[];
    readonly modelOverride?: string;
    readonly signal: AbortSignal;
    /** Optional synchronous runtime fence. Tools may require a specific account permission. */
    readonly assertAccess?: (require?: BotAccessRequirement) => void;
    /** Bound by the authenticated interactive transport for the originating user. */
    readonly searchGitHubConnections?: BotTurnGitHubSearch;
    /** Google grants come from the originating account's authenticated Bot session. */
    readonly google?: {
        readonly services: readonly BotGoogleService[];
        readonly isAvailable?: (service: BotGoogleService) => boolean;
        readonly execute: (request: BotGoogleToolRequest, signal: AbortSignal) => Promise<readonly {
            readonly id?: string;
            readonly title: string;
            readonly url?: string;
            readonly excerpt: string;
        }[]>;
    };
    /** Feishu and WeCom reads for services granted to this Bot. */
    readonly officeCli?: {
        readonly grants: readonly {
            readonly connector: OfficeCliConnector;
            readonly service: OfficeCliService;
        }[];
        readonly isAvailable?: (connector: OfficeCliConnector, service: OfficeCliService) => boolean;
        readonly execute: (request: {
            readonly connector: OfficeCliConnector;
            readonly service: OfficeCliService;
            readonly query?: string;
        }, signal: AbortSignal) => Promise<readonly {
            readonly title: string;
            readonly url?: string;
            readonly excerpt: string;
        }[]>;
    };
}
export interface BotRespondConfirmationInput {
    readonly scope: BotActorScope;
    readonly confirmId: string;
    readonly turnId: string;
    readonly toolCallId: string;
    readonly argsDigest: string;
    readonly decision: BotConfirmDecision;
}
export interface BotEngine {
    start(): Promise<void>;
    stop(): Promise<void>;
    sendTurnStream(input: BotSendTurnInput): AsyncIterable<BotStreamEvent>;
    cancelTurn(scope: BotActorScope, turnId: string, reason?: string): Promise<void>;
    respondConfirmation(input: BotRespondConfirmationInput): Promise<void>;
    listHistory(scope: BotActorScope, cursor?: string, limit?: number, order?: BotHistoryArgs["order"]): Promise<BotHistoryPage>;
    listSchedules(scope: BotActorScope): Promise<readonly BotSchedule[]>;
    createSchedule(scope: BotActorScope, spec: BotScheduleInput): Promise<BotSchedule>;
    updateSchedule(scope: BotActorScope, scheduleId: string, patch: BotSchedulePatch): Promise<BotSchedule>;
    pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    suspendAllForUser(botId: string, accountId: string): Promise<void>;
    purgeUserData(botId: string, accountId: string): Promise<void>;
    listActiveBrowserUsers?(): ReadonlyArray<{
        readonly botId: string;
        readonly accountId: string;
    }>;
}
