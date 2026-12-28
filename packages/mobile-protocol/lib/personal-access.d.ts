export type PersonalKind = 'workbench' | 'bot';
export declare const PERSONAL_PATH: {
    readonly pair: "/personal/pair/v1";
    readonly workbench: "/personal/workbench/v1";
    readonly bot: "/personal/bot/v1";
};
export declare const PERSONAL_INVITE_MS = 120000;
declare const actions: {
    readonly session: readonly ["session.read", "session.send", "pending.question", "pending.approval", "file.read"];
    readonly workspace: readonly ["session.create"];
    readonly bot: readonly ["bot.read", "bot.chat", "bot.model"];
};
export type PersonalResource = keyof typeof actions;
export type PersonalPermission = (typeof actions)[PersonalResource][number];
export interface PersonalRule {
    type: PersonalResource;
    id: string;
    actions: PersonalPermission[];
}
export interface PersonalScope {
    rules: PersonalRule[];
    validUntil?: number;
}
export interface PersonalIdentity {
    kind: PersonalKind;
    targetId: string;
    signKey: string;
    pin: string;
}
export interface PersonalInvite extends PersonalIdentity {
    v: 1;
    name: string;
    endpoint: string;
    inviteId: string;
    secret: string;
    expiresAt: number;
    scopeHint: {
        actions: PersonalPermission[];
        resources: number;
    };
    scopeHash: string;
}
export declare const isPersonalKind: (v: unknown) => v is PersonalKind;
export declare const isPersonalId: (v: unknown) => v is string;
export declare const isPersonalName: (v: unknown) => v is string;
export declare const isPersonalKey: (v: unknown) => v is string;
export declare const isPersonalResourceId: (v: unknown) => v is string;
export declare function personalHash(value: unknown): string;
/** Sort a detached copy. Duplicated rows must never compose a broader permission. */
export declare function parsePersonalScope(value: unknown, kind: PersonalKind): PersonalScope | null;
export declare function personalAllows(scope: PersonalScope, type: PersonalResource, id: string, action: PersonalPermission, now?: number): boolean;
export declare function isPersonalLanHost(value: string): boolean;
/** Match raw bytes before URL normalization (in particular decimal, octal and dot segment forms). */
export declare function parsePersonalEndpoint(value: unknown): {
    host: string;
    port: number;
} | null;
export declare function encodePersonalInvite(invite: PersonalInvite): string;
export declare function parsePersonalInvite(text: string, kind: PersonalKind, now?: number): PersonalInvite | null;
export {};
