import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import { type GoogleCalendarEventMeta, type GoogleDriveFileMeta } from "../google-api.ts";
import type { BotGoogleToolRequest } from "../google-connections.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
export declare const CET079_CONNECTOR_WRITE_TOOLS: Set<string>;
export declare function isCet079ConnectorWriteTool(toolName: string | undefined): boolean;
/**
 * Unified business execution outcome classification for ALL CET-079 connector write tools
 * (Google, QQ Mail, GitHub CLI, Feishu CLI, WeCom CLI, reviewed remote MCP).
 * Ensures non-zero CLI exit codes, `ok: false`, and MCP `isError: true` are NEVER recorded as `succeeded`.
 */
export declare function classifyConnectorWriteResult(result: unknown, toolName?: string): {
    readonly outcome: "succeeded" | "failed" | "unknown";
    readonly reasonCode?: string;
};
/** Generates a valid Google Calendar event ID (base32hex [a-v0-9], 5-1024 chars). */
export declare function createDeterministicCalendarEventId(): string;
export interface ConnectorPreparedApproval {
    readonly title: string;
    readonly summary: string;
    readonly target: string;
    readonly impact: string;
    readonly risk: string;
    readonly preview: Record<string, unknown>;
    readonly binding: Record<string, unknown>;
    readonly connectorBinding: ConnectorWriteCardBinding;
}
export type StageApproval = (commit: () => void) => void;
export interface ConnectorWriteCardBinding {
    readonly kind: "google_calendar" | "google_gmail" | "google_drive" | "qq_mail" | "github" | "feishu" | "mcp";
    readonly app: string;
    readonly instance: string;
    readonly service: string;
    readonly action: string;
    readonly resourceId?: string;
    readonly snapshot: ConnectorExecutionSnapshot;
    readonly reconcile: Record<string, unknown>;
}
export interface GoogleCalendarWriteAdapter {
    readonly allowedActions: readonly ("create_event" | "update_event" | "delete_event")[];
    readonly resolveSnapshot: (action: "create_event" | "update_event" | "delete_event") => ConnectorExecutionSnapshot;
    readonly inspectEvent: (eventId: string, signal: AbortSignal) => Promise<GoogleCalendarEventMeta | null>;
    readonly executeWrite: (request: BotGoogleToolRequest, options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly beforeOutbound: () => void;
    }) => Promise<readonly {
        readonly id?: string;
        readonly title: string;
        readonly url?: string;
        readonly excerpt: string;
    }[]>;
}
export interface ConnectorOutboundClaimContext {
    readonly claimOutbound?: (reconcile?: Record<string, unknown>) => void;
}
export declare function createGoogleCalendarWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly calendarWrite: GoogleCalendarWriteAdapter;
}): (import("@mastra/core/tools").Tool<Record<string, unknown>, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_google_calendar_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string, stage?: StageApproval) => Promise<ConnectorPreparedApproval>;
}) | null;
export interface GoogleGmailWriteAdapter {
    readonly allowedActions: readonly ("create_draft" | "send")[];
    readonly resolveSnapshot: (action: "create_draft" | "send") => ConnectorExecutionSnapshot;
    readonly executeWrite: (request: BotGoogleToolRequest, options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly beforeOutbound: () => void;
    }) => Promise<readonly {
        readonly id?: string;
        readonly title: string;
        readonly url?: string;
        readonly excerpt: string;
    }[]>;
}
export declare function createGoogleGmailWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly gmailWrite: GoogleGmailWriteAdapter;
}): (import("@mastra/core/tools").Tool<Record<string, unknown>, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_google_gmail_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string, stage?: StageApproval) => Promise<ConnectorPreparedApproval>;
}) | null;
export interface GoogleDriveWriteAdapter {
    readonly allowedActions: readonly "create_file"[];
    readonly resolveSnapshot: (action: "create_file", resourceId?: string, candidateResourceIds?: readonly string[]) => ConnectorExecutionSnapshot;
    readonly inspectFile: (fileId: string, signal: AbortSignal) => Promise<GoogleDriveFileMeta | null>;
    readonly executeWrite: (request: BotGoogleToolRequest, options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly resourceId?: string;
        readonly beforeOutbound: () => void;
    }) => Promise<readonly {
        readonly id?: string;
        readonly title: string;
        readonly url?: string;
        readonly excerpt: string;
    }[]>;
}
export declare function createGoogleDriveWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly driveWrite: GoogleDriveWriteAdapter;
}): (import("@mastra/core/tools").Tool<{
    action: "create_file";
    name: string;
    content: string;
    mimeType: "text/plain" | "text/markdown" | "text/csv" | "application/vnd.google-apps.document";
    parentId?: string | undefined;
}, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_google_drive_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string, stage?: StageApproval) => Promise<ConnectorPreparedApproval>;
}) | null;
