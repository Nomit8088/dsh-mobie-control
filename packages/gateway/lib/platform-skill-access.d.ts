import { type SkillTarget } from '@dsh-mobile/protocol';
import { type ControlStore } from './platform-control-helpers.ts';
/** Supplied by the authenticated session, never taken from the resource request. */
export type SkillActor = {
    accountId: string;
    loginSessionId: string;
    registrationId?: string;
    deviceId?: string;
    deviceKeyFingerprint?: string;
};
export declare function skillSubject(store: ControlStore, actor: SkillActor, now: number): {
    accountId: string;
    admin: boolean;
    subject: string;
};
export declare function resourceSubject(store: ControlStore, actor: SkillActor, now: number): {
    subject: string;
    accountId: string;
    admin: boolean;
};
/** Distribution does not confer a dispatch lease or permission to execute a connector. */
export declare function skillAuthority(store: ControlStore, target: SkillTarget, now: number): {
    endpointEpoch: number;
    grantEpoch: number;
    policyRevision: number;
    expiresAt: number;
};
export declare function deliveryAuthority(store: ControlStore, target: SkillTarget, now: number): {
    fingerprint: string | number | bigint | NodeJS.NonSharedUint8Array | null;
    endpointEpoch: number;
    grantEpoch: number;
    policyRevision: number;
    expiresAt: number;
};
/**
 * Stable part of an authority. Routine policy renewal changes `policyRevision` and `expiresAt` but must not
 * revoke installed skills. Each permit still binds the live revision and expiry.
 */
export declare function deliveryBinding(store: ControlStore, target: SkillTarget, now: number): {
    fingerprint: string | number | bigint | NodeJS.NonSharedUint8Array | null;
    endpointEpoch: number;
    grantEpoch: number;
};
export type SkillEndpoint = {
    hostId: string;
    keyFingerprint: string;
} | {
    nodeId: string;
    keyFingerprint: string;
};
/** Compare current database grants with what the authenticated endpoint actually applied. */
export declare function skillProjection(store: ControlStore, actor: SkillEndpoint, now: number): {
    kind: "host";
    id: string;
    allows: (scope: SkillTarget) => boolean;
} | {
    kind: "node";
    id: string;
    allows: (target: SkillTarget) => boolean;
};
