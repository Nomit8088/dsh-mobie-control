import { type PersonalIdentity, type PersonalInvite, type PersonalKind } from './personal-access.ts';
export declare const PERSONAL_ERRORS: readonly ["pair/expired", "pair/busy", "pair/invalid", "pair/denied", "pair/cancelled", "auth/invalid", "auth/binding-revoked", "auth/expired", "protocol/incompatible", "protocol/bad-frame", "protocol/args-invalid", "permission/denied", "capability/unavailable", "storage/unavailable", "operation/conflict", "operation/unknown", "file/conflict", "turn/model-not-allowed", "quota/exceeded", "rate/limited", "authority/unavailable", "terminal/unavailable", "terminal/limit-reached", "terminal/control-unavailable"];
export type PersonalErrorCode = typeof PERSONAL_ERRORS[number];
export declare const isPersonalError: (v: unknown) => v is PersonalErrorCode;
export type PersonalDecision = 'allow' | 'deny';
export interface PersonalPairOpen {
    t: 'pair/open';
    v: 1;
    kind: PersonalKind;
    targetId: string;
    inviteId: string;
    secret: string;
    deviceKey: string;
    deviceName: string;
    phoneNonce: string;
}
export interface PersonalPairChallenge {
    t: 'pair/challenge';
    bindingId: string;
    targetNonce: string;
    bootId: string;
    scopeHash: string;
    expiresAt: number;
    proof: string;
}
export interface PersonalPairAccepted {
    t: 'pair/accepted';
    bindingId: string;
    grantRev: number;
    scopeHash: string;
    proof: string;
}
export interface PersonalConnectOpen {
    t: 'connect/open';
    v: 1;
    kind: PersonalKind;
    targetId: string;
    bindingId: string;
    phoneNonce: string;
    caps: string[];
}
export interface PersonalConnectChallenge {
    t: 'connect/challenge';
    bootId: string;
    connectionId: string;
    targetNonce: string;
    grantRev: number;
    caps: string[];
    proof: string;
}
export type PersonalContext = {
    targetId: string;
    ownerRef: string;
    limits: {
        maxFrameBytes: number;
    };
    validUntil?: number;
} & ({
    kind: 'workbench';
    workspaceIds: string[];
} | {
    kind: 'bot';
    botId: string;
    definitionRev: number;
    policyRev: number;
    activeThreadId: string;
    features: {
        threadsSummary: boolean;
        turnStatus: boolean;
        recentHistory: boolean;
        modelOptions: boolean;
    };
});
export interface PersonalConnectAccepted {
    t: 'connect/accepted';
    connectionId: string;
    grantRev: number;
    caps: string[];
    scopeHash: string;
    context: PersonalContext;
    proof: string;
}
export type PersonalHandshake = PersonalPairOpen | PersonalPairChallenge | PersonalPairAccepted | {
    t: 'pair/confirm';
    bindingId: string;
    decision: PersonalDecision;
    proof: string;
} | PersonalConnectOpen | PersonalConnectChallenge | PersonalConnectAccepted | {
    t: 'connect/prove';
    connectionId: string;
    proof: string;
} | {
    t: 'pair/rejected' | 'connect/rejected';
    code: PersonalErrorCode;
} | {
    t: 'connect/rejected';
    code: 'auth/binding-revoked';
    revokedProof: string;
};
/** Shape only. A peer is untrusted until the expected stage, transcript, key and effective grant all match. */
export declare function parsePersonalHandshake(value: unknown): PersonalHandshake | null;
export declare function personalPairTranscript(invite: PersonalInvite, open: PersonalPairOpen, challenge: Omit<PersonalPairChallenge, 'proof'>): {
    flow: "pair";
    v: number;
    path: "/personal/pair/v1";
    kind: PersonalKind;
    targetId: string;
    signKey: string;
    pin: string;
    name: string;
    inviteHash: string;
    inviteId: string;
    deviceKey: string;
    deviceName: string;
    phoneNonce: string;
    targetNonce: string;
    bootId: string;
    bindingId: string;
    scopeHash: string;
    expiresAt: number;
};
export declare function personalConnectTranscript(identity: PersonalIdentity, deviceKey: string, open: PersonalConnectOpen, challenge: Omit<PersonalConnectChallenge, 'proof'>): {
    flow: "connect";
    v: number;
    path: "/personal/workbench/v1" | "/personal/bot/v1";
    kind: PersonalKind;
    targetId: string;
    signKey: string;
    pin: string;
    deviceKey: string;
    bindingId: string;
    phoneNonce: string;
    targetNonce: string;
    bootId: string;
    connectionId: string;
    grantRev: number;
    requested: string[];
    caps: string[];
};
type Transcript = ReturnType<typeof personalPairTranscript> | ReturnType<typeof personalConnectTranscript>;
type Decision = {
    targetProof: string;
    decision: PersonalDecision;
};
type Acceptance = {
    deviceProof: string;
    result: Omit<PersonalPairAccepted, 'proof'> | Omit<PersonalConnectAccepted, 'proof'>;
};
/** UTF-8 domain + LF + canonical JSON. Each successive proof includes both earlier signed messages. */
export declare function personalProofText(transcript: Transcript, decision?: Decision, acceptance?: Acceptance): string;
export declare function personalShortCode(transcript: ReturnType<typeof personalPairTranscript>): string;
/** Only a committed tombstone is eligible. A socket close or an ordinary rejection never authorizes deletion. */
export declare function personalRevocationText(identity: PersonalIdentity, bindingId: string, phoneNonce: string): string;
export {};
