import { type BotLease, type BotLoginRevocation, type BotNodePolicySnapshot, type BotPersonalCommand, type BotPersonalSignedCommand, type BotSigned, type PlatformAudience, type PlatformPurpose, type PlatformSigned, type PlatformTimeRequest, type PlatformVerify } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
export declare const verifyEd25519: PlatformVerify;
export declare function ed25519Fingerprint(publicKey: string): string;
export declare class PlatformSigning {
    readonly kid: string;
    readonly publicKey: string;
    private readonly privateKey;
    private readonly store;
    constructor(store: PlatformStore, pem: string | Buffer);
    private signed;
    private getTrust;
    private persistKeyset;
    private keysetEnvelope;
    initialize(): PlatformSigned<'keyset'>;
    /** Local operator publishes a complete next set. The currently configured old key authorizes the transition. */
    publish(candidate: unknown): PlatformSigned<'keyset'>;
    assertActive(): void;
    verifyBusinessLease(value: unknown, hostId: string): PlatformSigned<'business-lease'>;
    keyset(afterVersion?: number): {
        latestVersion: number;
        keyset: PlatformSigned<'keyset'>;
    };
    time(request: PlatformTimeRequest): PlatformSigned;
    hostPolicySigningDeadline(): number;
    cachedDelivery(purpose: 'host-policy' | 'login-revocation' | 'session-share-receipt', stableId: string): PlatformSigned | null;
    issue<T extends Exclude<PlatformPurpose, 'keyset' | 'app-proof' | 'host-proof'>>(body: Pick<PlatformSigned<T>, 'schemaVersion' | 'purpose' | 'payload'>, audience: PlatformAudience, stableId?: string): PlatformSigned;
    hasBotKeyset(): boolean;
    private signedBot;
    private getBotTrust;
    private persistBotKeyset;
    private botKeysetEnvelope;
    initializeBotKeyset(options?: {
        recordAudit?: boolean;
    }): BotSigned<'bot-keyset'>;
    publishBotKeyset(candidate: unknown): BotSigned<'bot-keyset'>;
    botKeyset(afterVersion?: number): {
        latestVersion: number;
        keyset: BotSigned<'bot-keyset'>;
    };
    botPolicySigningDeadline(): number;
    cachedBotDelivery<T extends 'bot-policy' | 'bot-login-revocation'>(purpose: T, stableId: string): BotSigned<T> | null;
    private issueBot;
    signBotPersonalCommand(command: Omit<BotPersonalCommand, 'issuedAt' | 'expiresAt' | 'platformId'>, now: number): BotPersonalSignedCommand;
    signBotLease(lease: BotLease): BotSigned<'bot-lease'>;
    signBotPolicy(snapshot: BotNodePolicySnapshot, stableId?: string): BotSigned<'bot-policy'>;
    signBotLoginRevocation(revocation: BotLoginRevocation, stableId?: string): BotSigned<'bot-login-revocation'>;
}
