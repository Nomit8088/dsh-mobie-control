import { type BotErrorCode } from "./bot-contracts.ts";
export declare const BOT_CAP_CONNECTOR_ACCESS: "bot/v1/connector-access";
export declare const BOT_CAP_ACCOUNT_CONNECTORS: "bot/v1/account-connectors";
export declare const BOT_CONNECTOR_ACCESS_DEFAULT_LIMIT = 20;
export declare const BOT_CONNECTOR_ACCESS_MAX_LIMIT = 50;
export declare const BOT_CONNECTOR_ACCESS_PAGE_BYTES: number;
export declare const BOT_CONNECTOR_MAX_ACTIONS = 32;
export declare const BOT_CONNECTOR_MAX_SELECTED_IDS = 100;
export declare const BOT_CONNECTOR_MAX_UPSTREAM_LABELS = 32;
export declare const BOT_CONNECTOR_APPS: readonly ["google", "qq", "github", "feishu", "wecom", "mcp"];
export type BotConnectorApp = (typeof BOT_CONNECTOR_APPS)[number];
export declare const BOT_CONNECTOR_CONNECTION_STATES: readonly ["disconnected", "connected", "reauthorize"];
export type BotConnectorConnectionState = (typeof BOT_CONNECTOR_CONNECTION_STATES)[number];
export declare const BOT_CONNECTOR_UPSTREAM_STATES: readonly ["verified", "partial", "unknown"];
export type BotConnectorUpstreamState = (typeof BOT_CONNECTOR_UPSTREAM_STATES)[number];
export declare const BOT_CONNECTOR_ACCESS_REASONS: readonly ["ok", "disabled", "blocked", "unavailable", "reauthorize", "restricted"];
export type BotConnectorAccessReason = (typeof BOT_CONNECTOR_ACCESS_REASONS)[number];
export declare const BOT_CONNECTOR_BLOCKED_BY: readonly ["app", "service", "both"];
export type BotConnectorBlockedBy = (typeof BOT_CONNECTOR_BLOCKED_BY)[number];
export declare const BOT_CONNECTOR_OPERATION_STATES: readonly ["needs_auth", "pending", "applied", "cancelled", "expired", "failed", "unknown"];
export type BotConnectorOperationState = (typeof BOT_CONNECTOR_OPERATION_STATES)[number];
export type BotConnectorResourceKind = "primary" | "account" | "selected";
export interface BotConnectorServiceSpec {
    readonly app: BotConnectorApp;
    readonly service: string;
    readonly readActions: readonly string[];
    readonly writeActions: readonly string[];
    readonly sensitiveActions: readonly string[];
    readonly allActions: readonly string[];
    readonly allowedResources: readonly BotConnectorResourceKind[];
    readonly defaultResource: BotConnectorResourceKind;
    readonly allowGroupRead: boolean;
    readonly allowScheduleRead: boolean;
}
export declare const BOT_CONNECTOR_SERVICE_CATALOG: readonly BotConnectorServiceSpec[];
export declare function getBotConnectorServiceSpec(app: BotConnectorApp, service: string): BotConnectorServiceSpec | undefined;
export declare function listBotConnectorServiceSpecs(app: BotConnectorApp): readonly BotConnectorServiceSpec[];
export interface BotConnectorTarget {
    readonly app: BotConnectorApp;
    readonly instance: string;
}
export type BotConnectorResource = {
    readonly kind: "primary";
} | {
    readonly kind: "account";
} | {
    readonly kind: "selected";
    readonly ids: readonly string[];
};
export interface BotConnectorPolicy {
    readonly service: string;
    readonly actions: readonly string[];
    readonly resource: BotConnectorResource;
    readonly groupRead: boolean;
    readonly scheduleRead: boolean;
}
export type BotConnectorChangeRequest = {
    readonly kind: "service";
    readonly policy: BotConnectorPolicy;
    readonly email?: string;
} | {
    readonly kind: "exception";
    readonly service: string;
    readonly botId: string;
    readonly blocked: boolean;
} | {
    readonly kind: "disconnect";
};
export type BotConnectorChangeSnapshot = {
    readonly kind: "service";
    readonly policy: BotConnectorPolicy;
} | {
    readonly kind: "exception";
    readonly service: string;
    readonly botId: string;
    readonly blocked: boolean;
} | {
    readonly connected: boolean;
};
export interface BotConnectorUpstreamSummary {
    readonly state: BotConnectorUpstreamState;
    readonly labels: readonly string[];
}
export interface BotConnectorAccessRow {
    readonly target: BotConnectorTarget;
    readonly service: string;
    readonly connection: BotConnectorConnectionState;
    readonly revision: number;
    readonly upstream: BotConnectorUpstreamSummary;
    readonly policy: BotConnectorPolicy;
    readonly following: number;
    readonly excluded: number;
    readonly accountLabel?: string;
    readonly instanceLabel?: string;
    readonly botId?: string;
    readonly blocked?: boolean;
    readonly blockedBy?: BotConnectorBlockedBy;
    readonly effectiveActions?: readonly string[];
    readonly reason?: BotConnectorAccessReason;
}
export interface BotConnectorMemberRow {
    readonly botId: string;
    readonly displayName: string;
    readonly blocked: boolean;
    readonly blockedBy?: BotConnectorBlockedBy;
    readonly effectiveActions: readonly string[];
    readonly reason: BotConnectorAccessReason;
}
export interface BotConnectorAffectedSummary {
    readonly following: number;
    readonly excluded: number;
    readonly pendingCards: number;
    readonly knownSchedules: number;
    readonly morePossible: boolean;
}
export type BotConnectorAccessRequest = {
    readonly schemaVersion: 1;
    readonly action: "list";
    readonly view: "apps";
    readonly cursor?: string;
    readonly limit?: number;
} | {
    readonly schemaVersion: 1;
    readonly action: "list";
    readonly view: "bot";
    readonly botId: string;
    readonly cursor?: string;
    readonly limit?: number;
} | {
    readonly schemaVersion: 1;
    readonly action: "list";
    readonly view: "members";
    readonly target: BotConnectorTarget;
    readonly service: string;
    readonly cursor?: string;
    readonly limit?: number;
} | {
    readonly schemaVersion: 1;
    readonly action: "preview";
    readonly target: BotConnectorTarget;
    readonly expectedRevision: number;
    readonly change: BotConnectorChangeRequest;
} | {
    readonly schemaVersion: 1;
    readonly action: "apply";
    readonly previewId: string;
    readonly expectedRevision: number;
    readonly operationId: string;
} | {
    readonly schemaVersion: 1;
    readonly action: "status" | "cancel";
    readonly operationId: string;
};
export interface BotConnectorOperationResult {
    readonly operationId: string;
    readonly state: BotConnectorOperationState;
    readonly revision?: number;
    readonly expiresAt?: number;
    readonly code?: BotErrorCode;
}
export type BotConnectorAccessResponse = {
    readonly schemaVersion: 1;
    readonly action: "list";
    readonly snapshotRevision: string;
    readonly items: readonly BotConnectorAccessRow[] | readonly BotConnectorMemberRow[];
    readonly nextCursor?: string;
} | {
    readonly schemaVersion: 1;
    readonly action: "preview";
    readonly previewId: string;
    readonly expiresAt: number;
    readonly revision: number;
    readonly before: BotConnectorChangeSnapshot;
    readonly after: BotConnectorChangeSnapshot;
    readonly affected: BotConnectorAffectedSummary;
    readonly upstreamAdded: readonly string[];
    readonly requiresAuth: boolean;
} | ({
    readonly schemaVersion: 1;
    readonly action: "apply" | "status" | "cancel";
} & BotConnectorOperationResult);
export interface BotConnectorChangedFrame {
    readonly t: "bot/connector/changed";
    readonly schemaVersion: 1;
    readonly target: BotConnectorTarget;
    readonly revision: number;
}
export declare function isBotConnectorApp(value: unknown): value is BotConnectorApp;
export declare function isBotConnectorPreviewId(value: unknown): value is string;
export declare function isBotConnectorCursor(value: unknown): value is string;
export declare function isBotConnectorTarget(value: unknown): value is BotConnectorTarget;
export declare function isBotConnectorPolicyForApp(app: BotConnectorApp, value: unknown): value is BotConnectorPolicy;
export declare function parseBotConnectorAccessRequest(raw: unknown): BotConnectorAccessRequest | null;
export declare function parseBotConnectorAccessResponse(raw: unknown): BotConnectorAccessResponse | null;
export declare function isBotConnectorChangedFrame(value: unknown): value is BotConnectorChangedFrame;
