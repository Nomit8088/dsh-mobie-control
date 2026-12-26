import { type EnvironmentPlan, type EnvironmentSigned } from '@dsh-mobile/protocol';
import { type EnvironmentSetupDelivery, type EnvironmentSetupSigned } from '@dsh-mobile/protocol';
import { type BotUpgradeIntent, type SignedBotUpgradeIntent, type BotTaskDirectory, type BotTaskLease, type SkillDelivery, type SkillSigned, type SkillUnsigned, type BotLease, type BotLoginRevocation, type BotNodePolicySnapshot, type BotPersonalCommand, type BotPersonalSignedCommand, type BotSigned, type PlatformAudience, type PlatformPurpose, type PlatformSigned, type PlatformTimeRequest, type PlatformVerify, type TrustBundle } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
import { TrustAuthority } from './trust-authority.ts';
export declare const verifyEd25519: PlatformVerify;
export declare function ed25519Fingerprint(publicKey: string): string;
/**
 * Signing facade used by the API/control/bot planes. Every object is signed by
 * the active leaf key of its domain; the operator key is only the trust root.
 */
export declare class PlatformSigning {
    readonly trust: TrustAuthority;
    private readonly store;
    constructor(store: PlatformStore, rootPem: string | Buffer);
    /** Root key id (also the kid of every keyset document). */
    get kid(): string;
    /** Create the genesis root and leaf keys if needed and execute one planner step. Throws if signing is impossible. */
    initialize(): TrustBundle;
    bundle(): TrustBundle;
    /** Self-check against the document consumers currently hold: never hand out an object they would reject. */
    private selfCheck;
    private domainOf;
    signTask(payload: BotTaskDirectory | BotTaskLease): {
        signature: string;
        schemaVersion: 1;
        purpose: "bot-task-lease";
        payload: BotTaskLease;
        kid: string;
        issuer: string;
        audience: {
            kind: "host";
            hostId: string;
        };
    } | {
        signature: string;
        schemaVersion: 1;
        purpose: "bot-task-directory";
        payload: BotTaskDirectory;
        kid: string;
        issuer: string;
        audience: {
            kind: "node";
            nodeId: string;
        };
    };
    signEnvironment(payload: EnvironmentPlan): EnvironmentSigned;
    signEnvironmentSetup(payload: EnvironmentSetupDelivery): EnvironmentSetupSigned;
    signSkill(body: Omit<SkillUnsigned, 'issuer' | 'kid' | 'schemaVersion'>): SkillSigned;
    private skillContext;
    skillRelease(signature: string, expected: SkillDelivery, now: number): {
        schemaVersion: 1;
        issuer: string;
        kid: string;
    } & {
        purpose: "skill-release";
        payload: import("@dsh-mobile/protocol").SkillReleaseEvidence;
    } & {
        signature: string;
    };
    checkSkillDelivery(signature: string, expected: SkillDelivery, now: number): void;
    verifyBusinessLease(value: unknown, hostId: string): PlatformSigned<'business-lease'>;
    time(request: PlatformTimeRequest): PlatformSigned;
    /** Policies may last up to the protocol maximum; the active key always covers that. */
    hostPolicySigningDeadline(): number;
    botPolicySigningDeadline(): number;
    cachedDelivery(purpose: 'host-policy' | 'login-revocation' | 'session-share-receipt', stableId: string): PlatformSigned | null;
    issue<T extends Exclude<PlatformPurpose, 'app-proof' | 'host-proof'>>(body: Pick<PlatformSigned<T>, 'schemaVersion' | 'purpose' | 'payload'>, audience: PlatformAudience, stableId?: string): PlatformSigned<T>;
    cachedBotDelivery<T extends 'bot-policy' | 'bot-login-revocation'>(purpose: T, stableId: string): BotSigned<T> | null;
    private issueBot;
    signBotPersonalCommand(command: Omit<BotPersonalCommand, 'issuedAt' | 'expiresAt' | 'platformId'>, now: number): BotPersonalSignedCommand;
    signBotUpgradeIntent(input: BotUpgradeIntent): SignedBotUpgradeIntent;
    signBotLease(lease: BotLease): BotSigned<'bot-lease'>;
    signBotPolicy(snapshot: BotNodePolicySnapshot, stableId?: string): BotSigned<'bot-policy'>;
    signBotLoginRevocation(revocation: BotLoginRevocation, stableId?: string): BotSigned<'bot-login-revocation'>;
}
