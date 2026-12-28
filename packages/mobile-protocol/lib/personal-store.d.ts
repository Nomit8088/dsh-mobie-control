import { type PersonalIdentity, type PersonalScope } from './personal-access.ts';
import { type PersonalOperation, type PersonalRpc, type PersonalStatus } from './personal-rpc.ts';
export interface PersonalBinding {
    bindingId: string;
    deviceKey: string;
    deviceName: string;
    scope: PersonalScope;
    witness: string;
    grantRev: number;
    createdAt: number;
}
type BindingInput = Omit<PersonalBinding, 'grantRev' | 'createdAt'>;
type Created = {
    operationId: string;
    resourceId: string;
    resultId: string;
    resultWitness: string;
};
/** One process holds both files exclusively. Rollback journals and their super-journal live beside the databases. */
export declare class PersonalStore {
    private readonly db;
    private readonly kind;
    private readonly owner;
    private readonly files;
    private readonly identities;
    private readonly bindings;
    private readonly revoked;
    private readonly operations;
    private blocked;
    private closed;
    private lastTime;
    private expiredThrough;
    /** A handoff must never recover an operation, create a database or change authority. Hold both read locks through confirmation. */
    static inspectReleased<T extends string>(dir: string, identity: PersonalIdentity, confirm: (stamp: string) => T): T;
    constructor(dir: string, identity: PersonalIdentity, create?: boolean);
    private assertOpen;
    private now;
    private active;
    private put;
    private commit;
    private hostRequestId;
    private restore;
    bind(input: BindingInput): PersonalBinding;
    get(bindingId: string): PersonalBinding | undefined;
    list(): PersonalBinding[];
    private grant;
    isRevoked(bindingId: string): boolean;
    revoke(bindingId: string, expectedRev: number): void;
    replace(bindingId: string, expectedRev: number, scope: PersonalScope, witness: string): PersonalBinding;
    created(bindingId: string, grantRev: number): Created[];
    private allows;
    begin(bindingId: string, grantRev: number, req: PersonalRpc, resourceId: string): {
        fresh: boolean;
        operation: PersonalOperation;
        hostRequestId: string;
    };
    mark(bindingId: string, grantRev: number, operationId: string, status: PersonalStatus, resultId?: string, resultWitness?: string): void;
    /** Only the original, acknowledged decision can acquire late settlement evidence. */
    confirmDecision(bindingId: string, grantRev: number, operationId: string, requestDigest: string): void;
    lookup(bindingId: string, grantRev: number, operationId: string): PersonalOperation;
    close(): void;
}
export {};
