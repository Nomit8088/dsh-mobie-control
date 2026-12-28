import { type PersonalIdentity, type PersonalInvite, type PersonalScope } from './personal-access.ts';
import { type PersonalContext, type PersonalDecision, type PersonalErrorCode } from './personal-handshake.ts';
import { type PersonalRpc, type PersonalOperation } from './personal-rpc.ts';
import type { PersonalBinding, PersonalStore } from './personal-store.ts';
import { type PersonalRoutes } from './personal-routes.ts';
export interface PersonalChannel {
    send(value: unknown): void;
    close(code: number): void;
}
export interface PersonalPeer extends PersonalBinding {
    connectionId: string;
    caps: string[];
    recheck(): void;
    emit(event: unknown): void;
    created(): ReturnType<PersonalStore['created']>;
    commitCreated(operationId: string, resultId: string, witness: string): void;
    settleTurn(operationId: string, turnId: string, status: 'completed' | 'failed' | 'cancelled' | 'incomplete' | 'unknown' | 'not_dispatched'): void;
}
export interface PersonalBusiness {
    request(req: PersonalRpc, hostRequestId?: string): Promise<unknown>;
    checkOperation(operation: PersonalOperation, request?: PersonalRpc, confirmDecision?: (requestDigest: string) => void): Promise<void>;
    close(): void;
}
export interface PersonalTargetOptions {
    identity: PersonalIdentity;
    name: string;
    store: PersonalStore;
    caps: readonly string[];
    monotonic?: () => number;
    sign(text: string): string;
    recheck(): void;
    prepare(scope: PersonalScope): Promise<string>;
    capabilities?(binding: PersonalBinding): readonly string[];
    routes?(): PersonalRoutes;
    context(binding: PersonalBinding, caps: string[]): PersonalContext;
    open(peer: PersonalPeer): Promise<PersonalBusiness>;
}
export declare class PersonalTargetServer {
    private readonly options;
    private readonly bootId;
    private readonly now;
    private readonly active;
    private readonly channels;
    private invitation?;
    private revision;
    private stopped;
    constructor(options: PersonalTargetOptions);
    private recheck;
    invite(endpoint: string, raw: PersonalScope): Promise<PersonalInvite>;
    private drop;
    cancel(inviteId: string, code?: PersonalErrorCode): void;
    private current;
    invitationInfo(): {
        inviteId: string;
        expiresAt: number;
        scope: PersonalScope;
    } | undefined;
    pending(): {
        inviteId: string;
        bindingId: string;
        deviceName: string;
        expiresAt: number;
        shortCode: string;
        phoneOK: boolean;
        ownerOK: boolean;
    } | undefined;
    devices(): {
        bindingId: string;
        deviceName: string;
        grantRev: number;
        scope: PersonalScope;
        createdAt: number;
    }[];
    /** Local owner side of the first-message check. Never expose a prompt, host ID or cross-device receipt. */
    messageReceipt(bindingId: string, grantRev: number, operationId: string): "unknown" | "accepted" | "not_dispatched";
    decide(inviteId: string, bindingId: string, decision: PersonalDecision, ownerCheck?: () => void): Promise<void>;
    private commit;
    revoke(bindingId: string, expectedRev: number): void;
    replace(bindingId: string, expectedRev: number, raw: PersonalScope, ownerCheck?: () => void): Promise<void>;
    close(): void;
    /** One protocol per physical socket, with at most one in-flight handshake step. */
    attach(flow: 'pair' | 'connect', wire: PersonalChannel): {
        receive: (value: unknown) => Promise<void>;
        detach: () => void;
    };
}
