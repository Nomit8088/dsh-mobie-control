import { type PushAccountAuthorization, type PushAccountRecipient, type PushRecipient, type PushTarget } from "@dsh-mobile/protocol";
import { type Ed25519Signer, type PlatformHttpTransport } from "./platform-http.ts";
export declare function hostPushEventId(hostId: string, kind: PushTarget["kind"], sessionId: string, source: string | number): string | undefined;
export type LivePushEvent = PushTarget & {
    eventId: string;
    occurredAt: number;
    expiresAt: number;
};
export interface LocalPushAuthorization {
    checkedAt: number;
    policyExpiresAt: number;
    policyRevision: number;
    aclRevision: number | null;
    subscriptionIds: string[];
    accountAuthorizations?: PushAccountAuthorization[];
}
interface Options {
    hostId: string;
    signer: Ed25519Signer;
    transport: PlatformHttpTransport;
    authorize(event: LivePushEvent, recipients: readonly PushRecipient[], accountRecipients?: readonly PushAccountRecipient[]): LocalPushAuthorization | null;
    currentPolicyRevision(): number | null;
    pendingCurrent?(pendingId: string): boolean;
    now?(): number;
}
/** In-memory, live-only queue. Event ID is the durable Gateway deduplication key. */
export declare class BridgePushReporter {
    private readonly entries;
    private readonly now;
    private timer;
    private busy;
    private discovered;
    private discovering;
    private discoveryAt;
    private stopped;
    private readonly options;
    constructor(options: Options);
    get available(): boolean;
    start(): void;
    enqueue(event: LivePushEvent, initialOnline: ReadonlySet<string>, initialOnlineAccounts?: ReadonlySet<string>): void;
    revoke(eventId: string): void;
    private markRevoked;
    recheck(sessionId?: string): void;
    dispose(): void;
    private tick;
    private discover;
    private live;
    private post;
    private mergeAccountOnline;
    private process;
    private sendRevocation;
}
export {};
