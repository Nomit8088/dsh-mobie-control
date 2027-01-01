import { type BotPrivateEdit } from "@dsh-mobile/protocol";
import type { ConnectorPreparedApproval, StageApproval } from "../capabilities/google-writes.ts";
import type { BotConfirmationRow } from "../ledger.ts";
export interface LiveEditor {
    args: Record<string, unknown>;
    preview: (args: Record<string, unknown>) => Record<string, unknown>;
    prepare?: (args: unknown, call: string, stage: StageApproval) => Promise<ConnectorPreparedApproval>;
    check: (row: BotConfirmationRow) => void;
    commit: (row: BotConfirmationRow, args: Record<string, unknown>, binding?: Record<string, unknown>) => void;
}
export declare function editableFields(tool: string, input: Record<string, unknown>, preview?: Record<string, unknown>): BotPrivateEdit[];
export declare function stageLiveEdit(editor: LiveEditor, original: BotConfirmationRow, changes: BotPrivateEdit[]): Promise<{
    row: {
        argsDigest: string;
        title: string;
        summary: string;
        argsPreview: Record<string, unknown>;
        nodeId: string;
        botId: string;
        accountId: string;
        status: import("../ledger.ts").BotConfirmationLedgerStatus;
        settledAt: number | null;
        legacyLive?: true;
        confirmId: string;
        turnId: string;
        toolCallId: string;
        toolName: string;
        allowTurnGrant?: boolean;
        createdAt: number;
        expiresAt: number;
    };
    args: {
        request: {
            [x: string]: unknown;
        };
    } | {
        [x: string]: unknown;
        request?: undefined;
    };
    prepared: ConnectorPreparedApproval | undefined;
    commit: () => void;
}>;
export interface RevisedInput {
    original: string;
    tool: string;
    args: Record<string, unknown>;
    binding?: Record<string, unknown>;
    digest: string;
}
/** Mastra resumes the original call. Swap in only the exact revision that won manual approval. */
export declare function approvedInput(revised: Map<string, RevisedInput>, call: string, tool: string, original: unknown): unknown;
