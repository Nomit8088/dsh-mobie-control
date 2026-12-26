import { type PlatformResult } from './platform.ts';
import { type PlatformTime, type PlatformVerify } from './platform-sign.ts';
import { type TrustKeyset } from './trust-keys.ts';
import { type SkillTarget } from './skill-resources.ts';
interface Artifact {
    releaseId: string;
    manifestDigest: string;
    bundleDigest: string;
    treeDigest: string;
    bytes: number;
}
export interface SkillReleaseEvidence extends Artifact {
    skillId: string;
    version: string;
    createdAt: number;
}
interface Binding {
    target: SkillTarget;
    grantEpoch: number;
    policyRevision: number;
}
export type SkillDelivery = Binding & {
    deliveryId: string;
    skillId: string;
    desiredRevision: number;
    issuedAt: number;
    expiresAt: number;
} & ({
    action: 'remove';
} | ({
    action: 'install' | 'rollback';
} & Artifact));
export type SkillUnsigned = {
    schemaVersion: 1;
    issuer: string;
    kid: string;
} & ({
    purpose: 'skill-release';
    payload: SkillReleaseEvidence;
} | {
    purpose: 'host-skill-delivery' | 'bot-skill-delivery';
    payload: SkillDelivery;
});
export type SkillSigned = SkillUnsigned & {
    signature: string;
};
export interface SkillVerifyContext {
    issuer: string;
    keyset: TrustKeyset;
    time: PlatformTime;
    verify: PlatformVerify;
}
export declare function isSkillReleaseEvidence(v: unknown): v is SkillReleaseEvidence;
export declare function isSkillDelivery(v: unknown): v is SkillDelivery;
export declare function matchesSkillReport(report: unknown, delivery: SkillDelivery): boolean;
export declare function parseSkillSigned(value: unknown): SkillSigned | null;
export declare function skillSigningBytes(value: SkillUnsigned | SkillSigned): Uint8Array;
export declare function verifySkillRelease(value: unknown, ctx: SkillVerifyContext): PlatformResult<SkillReleaseEvidence>;
export declare function verifySkillDelivery(value: unknown, ctx: SkillVerifyContext & Binding): PlatformResult<SkillDelivery>;
export {};
