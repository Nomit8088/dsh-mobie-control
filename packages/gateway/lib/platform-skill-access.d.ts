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
/** Distribution does not confer a dispatch lease or permission to execute a connector. */
export declare function skillAuthority(store: ControlStore, target: SkillTarget, now: number): {
    grantEpoch: number;
    policyRevision: number;
    expiresAt: number;
};
