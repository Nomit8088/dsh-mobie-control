import type { LibSQLStore } from "@mastra/libsql";
import { type BotPrivateCard, type BotPrivateCardArgs, type BotPrivateCardResult, type BotPrivateDecideArgs, type BotPrivateDecideResult, type BotPrivateSource, type BotPrivateReviseArgs, type BotPrivateEdit } from "@dsh-mobile/protocol";
import type { BotConfirmationRow, BotLedger } from "../ledger.ts";
import { type PrivateConnectorReconcileDeps } from "../private-connectors.ts";
import type { PrivateGitlab, GitLabApprovalContext } from "../private-gitlab.ts";
import type { ReplyIssue } from "../reply-action-read.ts";
import { type ApprovalTransfer } from "../private-ledger.ts";
import type { PrivateContext } from "./types.ts";
import { type LiveEditor } from "./approval-edits.ts";
export declare function liveRecord(row: BotConfirmationRow, source: BotPrivateSource, connectorBinding?: string): {
    connectorBinding?: string | undefined;
    card: BotPrivateCard;
    toolName: string;
};
/** A legacy response must not bypass a new live card's incomplete preview. */
export declare function verifyLivePreview(card: BotPrivateCard, row: BotConfirmationRow, editor?: LiveEditor): void;
type Options = {
    editor?: (confirmId: string) => LiveEditor | undefined;
    rewrite?: (ctx: PrivateContext, fields: BotPrivateEdit[], prompt: string, check: () => void) => Promise<unknown>;
    ledger: BotLedger;
    storage: LibSQLStore;
    gitlab?: PrivateGitlab;
    connectors?: PrivateConnectorReconcileDeps;
    now: () => number;
    original: (botId: string, accountId: string, threadId: string, messageId: string) => string | null;
    originalAssistant: (botId: string, accountId: string, threadId: string, messageId: string) => string | null;
    confirmationTtlMs?: number;
};
export declare class PrivateApprovals {
    #private;
    constructor(options: Options);
    private checkOriginal;
    /** Reads only. The returned synchronous registration runs inside the action consumption transaction. */
    prepareSave(ctx: PrivateContext, source: BotPrivateSource, issue: ReplyIssue): Promise<{
        register: () => BotPrivateCard;
        targetRevision: string;
    }>;
    prepare(ctx: GitLabApprovalContext, source: BotPrivateSource, text: string, runId: string, toolCallId: string, args: Record<string, unknown>, ttl: number, settlement: ApprovalTransfer["settlement"]): Promise<boolean>;
    activate(confirmId: string): void;
    recover(): Promise<void>;
    private context;
    details(ctx: PrivateContext, args: BotPrivateCardArgs): Promise<BotPrivateCardResult>;
    revise(ctx: PrivateContext, args: BotPrivateReviseArgs): Promise<BotPrivateCardResult>;
    decide(ctx: PrivateContext, args: BotPrivateDecideArgs, consumeLive: () => void, wakeLive: () => void): Promise<BotPrivateDecideResult>;
}
export {};
