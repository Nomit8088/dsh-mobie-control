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
    /** Canonical domain id: the stable id for a new claim, or the id a pre-existing
     * record was enrolled under (the platform's signed policy already names it). */
    get domainId(): string;
    private readonly root;
    private readonly identity;
    private readonly stableId;
    private readonly marker;
    private readonly anchor;
    private enrolledDomain;
    private observedClaim;
    private observedFloor;
    constructor(root: string);
    /**
     * Resolve the domain id stored on a record. Older builds hashed `st_dev`,
     * which moves with the mount, so the same directory can carry an id that no
     * longer recomputes after a reboot. Keep that id when the legacy formula over
     * this inode and creation time proves it belongs to this directory; otherwise
     * fail closed.
     */
    private canonicalDomain;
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
