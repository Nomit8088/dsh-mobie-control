import type { TaskResource, TaskResourceClaims } from './task-resource-claims.ts';
import type { SetupOccupancy, SetupOccupancyClaim } from './environment-setup-host.ts';
export type SetupOccupancyLedger = Pick<TaskResourceClaims, 'acquire' | 'release' | 'active'>;
export interface SetupTaskResourceOccupancyOptions {
    ledger: SetupOccupancyLedger;
    /** Verified principal digest for the P5 `owner` field when a claim does not carry its own. */
    owner?: string;
    /** Optional host-configured identities for one claim (test DB, service, port, shared interpreter).
     *  `null` means the inventory is unknown, which blocks the claim. */
    sharedResources?(claim: SetupOccupancyClaim): readonly TaskResource[] | null;
}
/** Same structural overlap the P5 ledger uses for claim conflicts: path containment (including mount
 *  aliases through the dev:ino ancestor chain), port equality and same-kind logical id equality.
 *  The ledger's acquire remains the authoritative check. */
export declare function setupTaskResourceOverlap(a: TaskResource, b: TaskResource): boolean;
export declare function createTaskResourceClaimsOccupancy(options: SetupTaskResourceOccupancyOptions): SetupOccupancy;
