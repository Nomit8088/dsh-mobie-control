export interface FixedOwnerClaim {
    hostId: string;
    platformId: string;
    ownerId: string;
    authorityPath: string;
    operationId: string;
}
/** Immutable domain-wide owner. SQLite's rollback-journal multi-file transaction
 * mirrors the floor inside and outside the history directory, independently of
 * the bridge authority snapshot + witness. All opens derive both names from the
 * same physical directory. Lost, corrupt or partially initialized evidence blocks.
 * A restore of ALL local evidence requires an independent central witness. */
export declare class FixedOwnerDomain {
    readonly domainId: string;
    private readonly root;
    private readonly marker;
    private readonly anchor;
    private observedClaim;
    private observedFloor;
    constructor(root: string);
    private exists;
    private row;
    private snapshot;
    read(): FixedOwnerClaim | undefined;
    private transaction;
    claim(expected: FixedOwnerClaim): void;
    assert(expected: FixedOwnerClaim): void;
    floor(expected: FixedOwnerClaim): number;
    advance(expected: FixedOwnerClaim, previous: number, next: number): void;
}
