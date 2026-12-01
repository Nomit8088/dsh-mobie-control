import { type PlatformChallenge, type PlatformProofPurpose, type PlatformSubject } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
export type ProofIdentity = {
    issuer: string;
    publicKey: string;
    keyFingerprint: string;
    loginSessionId: string | null;
    subject: PlatformSubject | null;
    registrationId?: string | undefined;
};
export type ProofRequest = {
    method: 'POST' | 'GET';
    path: string;
    bodyDigest: string;
    purpose: PlatformProofPurpose;
    host: boolean;
};
export declare class PlatformProofs {
    private readonly store;
    constructor(store: PlatformStore);
    private challenge;
    create(request: ProofRequest, identity: () => ProofIdentity): PlatformChallenge;
    private verify;
    check(id: string, proof: unknown, request: ProofRequest, identity: () => ProofIdentity): void;
    consume<T>(id: string, proof: unknown, request: ProofRequest, identity: () => ProofIdentity, fn: (now: number) => T): T;
}
