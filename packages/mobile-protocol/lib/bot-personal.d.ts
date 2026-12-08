/** Personal Bot lifecycle, settings, and signed node commands. */
import { type BotDescriptor, type BotPersonaPreset, type BotPersonalAvatar, type BotResult, type BotVerify } from "./bot-contracts.ts";
import { type PlatformTime } from "./platform-sign.ts";
import { type TrustKeyset } from "./trust-keys.ts";
export declare const PLATFORM_APP_PERSONAL_BOTS_PATH: "/api/v1/app/bots/personal";
export declare const PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH: "/api/v1/app/bots/personal/operations";
export declare const PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH: "/api/v1/bot-nodes/personal/sync";
export declare const BOT_PERSONAL_STATES: readonly ["preparing", "ready", "failed", "disabled", "deleting", "deleted"];
export type BotPersonalState = (typeof BOT_PERSONAL_STATES)[number];
export interface BotPersonalItem {
    readonly nodeId: string;
    readonly botId: string;
    readonly displayName: string;
    readonly avatar: BotPersonalAvatar;
    readonly revision: number;
    readonly operationId: string;
    readonly state: BotPersonalState;
}
export interface BotPersonalAppDirectory {
    readonly schemaVersion: 1;
    readonly creation: {
        readonly limit: number;
        readonly used: number;
        readonly available: boolean;
    } | null;
    readonly bots: readonly BotPersonalItem[];
}
interface BotPersonalAppearance {
    readonly displayName: string;
    readonly avatar: BotPersonalAvatar;
}
type BotPersonalTarget = {
    readonly nodeId: string;
    readonly botId: string;
    readonly expectedRevision: number;
};
export type BotPersonalMutation = {
    readonly operationId: string;
} & (({
    readonly type: "create";
} & BotPersonalAppearance) | ({
    readonly type: "update";
} & BotPersonalTarget & BotPersonalAppearance) | ({
    readonly type: "delete";
} & BotPersonalTarget));
export interface BotPersonalSettings {
    readonly revision: number;
    readonly instructions: string;
    readonly personaPreset?: BotPersonaPreset;
    readonly memoryEnabled?: boolean;
    readonly inheritAccountMemory?: boolean;
    readonly disabledSkillIds?: readonly string[];
}
export interface BotPersonalSettingsSetArgs {
    readonly expectedRevision: number;
    readonly instructions?: string;
    readonly personaPreset?: BotPersonaPreset;
    readonly memoryEnabled?: boolean;
    readonly inheritAccountMemory?: boolean;
    readonly disabledSkillIds?: readonly string[];
}
export declare const parseBotPersonalItem: (value: unknown) => BotPersonalItem | null;
export declare const parseBotPersonalAppDirectory: (value: unknown) => BotPersonalAppDirectory | null;
export declare const parseBotPersonalMutation: (value: unknown) => BotPersonalMutation | null;
export declare const parseBotPersonalSettings: (value: unknown) => BotPersonalSettings | null;
export declare const parseBotPersonalSettingsSetArgs: (value: unknown) => BotPersonalSettingsSetArgs | null;
export interface BotPersonalCommand {
    readonly schemaVersion: 1;
    readonly platformId: string;
    readonly nodeId: string;
    readonly operationId: string;
    readonly botId: string;
    readonly ownerAccountId: string;
    readonly revision: number;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly change: ({
        readonly type: "upsert";
    } & BotPersonalAppearance) | {
        readonly type: "delete";
    };
}
export interface BotPersonalSignedCommand {
    readonly payload: BotPersonalCommand;
    readonly keyId: string;
    readonly signature: string;
}
export declare function botPersonalCommandSigningBytes(payload: BotPersonalCommand): Uint8Array;
/**
 * Verify a Gateway personal-bot command against the unified trust keyset
 * (bot domain, `bot-personal-command` purpose). The caller still checks
 * nodeId/platformId binding and operation idempotency.
 */
export declare function verifyBotPersonalCommand(signed: BotPersonalSignedCommand, context: {
    readonly keyset: TrustKeyset;
    readonly issuer: string;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
}): BotResult<BotPersonalCommand, "auth/invalid" | "auth/expired" | "authority/unavailable">;
export interface BotPersonalNodeAck {
    readonly operationId: string;
    readonly botId: string;
    readonly revision: number;
    readonly status: "applied" | "failed";
    readonly descriptor: BotDescriptor | null;
    readonly error: "revision-conflict" | "apply-failed" | null;
}
export interface BotPersonalNodeSyncRequest {
    readonly schemaVersion: 1;
    readonly acknowledgements: readonly BotPersonalNodeAck[];
}
export interface BotPersonalNodeSyncResponse {
    readonly schemaVersion: 1;
    readonly commands: readonly BotPersonalSignedCommand[];
}
export declare const parseBotPersonalNodeSyncRequest: (value: unknown) => BotPersonalNodeSyncRequest | null;
export declare const parseBotPersonalNodeSyncResponse: (value: unknown) => BotPersonalNodeSyncResponse | null;
export {};
