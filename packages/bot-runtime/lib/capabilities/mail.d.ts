import { type BotMailProvider } from "@dsh-mobile/protocol";
import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import { type BotMailToolRequest, type BotMailToolResult } from "../mail-connections.ts";
import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import type { ConnectorPreparedApproval } from "./google-writes.ts";
import type { BotToolMap } from "./registry.ts";
export interface MailWriteAdapter {
    readonly provider: BotMailProvider;
    readonly allowedActions: readonly ("create_draft" | "mark_read" | "mark_unread" | "send")[];
    readonly resolveSnapshot: (action: "create_draft" | "mark_read" | "mark_unread" | "send") => ConnectorExecutionSnapshot;
    readonly inspectMessage: (uid: number, folder: string | undefined, signal: AbortSignal) => Promise<import("../mail-client.ts").MailMessageDetail>;
    readonly executeWrite: (request: BotMailToolRequest, options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly beforeOutbound: () => void;
    }) => Promise<BotMailToolResult>;
}
export declare function createMailConnectorTools(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly mail: NonNullable<BotSendTurnInput["mail"]>;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly readOnlyOnly?: boolean;
}): BotToolMap;
/**
 * M3.3 — Approval-gated QQ Mail write tool (`bot_mail_write`).
 * - Single-message `delete` stays disabled because standard IMAP EXPUNGE removes all `\Deleted` messages in the folder.
 * - `mark_read` / `mark_unread` bind exact folder + UIDVALIDITY + UID before approval.
 * - `send` / `create_draft` freeze full recipients, subject, and body, with atomic pre-outbound claim.
 */
export declare function createMailWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly mailWrite: MailWriteAdapter;
}): (import("@mastra/core/tools").Tool<Record<string, unknown>, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_mail_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string, stage?: import("./google-writes.ts").StageApproval) => Promise<ConnectorPreparedApproval>;
}) | null;
