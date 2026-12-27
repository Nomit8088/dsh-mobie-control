import { type BotAccountPermissions, type BotCapabilityPack, type BotNodeCapabilitiesReport } from '@dsh-mobile/protocol';
/** Preserve the account's choices, including sub-grants hidden by the connectors switch. */
export declare function normalizeAccountPermissions(perms: BotAccountPermissions, allowComputer: boolean): BotAccountPermissions;
/** Older nodes validate signed policies exactly. A reported false still signals support for the field. */
export declare function projectNodePermissions(normalized: BotAccountPermissions, reported: BotNodeCapabilitiesReport | undefined, active: boolean, hasDispatchScope: boolean): BotAccountPermissions;
export declare function deriveCapabilityPacks(permissions: BotAccountPermissions | undefined, reported: BotNodeCapabilitiesReport | undefined): BotCapabilityPack[];
export declare function storedChatModels(json: string): string[];
/** Directory projection and fallback for historical registrations without an owner policy. */
export declare function storedBotAccess(row: {
    allowed_models_json: string;
    capabilities_json: string;
}): {
    allowedModels: string[];
    capabilityPacks: BotCapabilityPack[];
};
