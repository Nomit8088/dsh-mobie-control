import { type EnvironmentSetupDelivery, type SetupPreview, type SetupRecipePlan, type SetupToolName } from '@dsh-mobile/protocol';
import type { SetupHostContext, SetupLocalMapping, SetupOccupancyResource } from './environment-setup-host.ts';
export type SetupTargetState = 'absent' | 'empty' | 'existing-repo' | 'non-empty' | 'indirect';
export interface SetupToolFact {
    /** Resolved host executable, or the owner-staged artifact the executor copies to `<toolsPath>/<name>-<version>/`. */
    path: string;
    source: 'host' | 'staged';
    version: string;
    sha256: string;
}
/** Host-local facts for the executor. Never reported. Paths are '' when the mapping lacks the root (the preview is then blocked). */
export interface SetupLocalFacts {
    rootPath: string;
    rootIdentity: string;
    targetPath: string;
    venvPath: string;
    toolsPath: string;
    targetState: SetupTargetState;
    targetIdentity?: {
        dev: string;
        ino: string;
        birthtimeNs: string;
    };
    toolsDirExists: boolean;
    tools: Partial<Record<SetupToolName, SetupToolFact>>;
    interpreter?: {
        path: string;
        version: string;
        arch: string;
        sha256: string;
    };
    remote?: string;
    previewDigest: string;
}
/** Roots as in P2 plus the `setup` section. Unknown keys are ignored; nothing is expanded or resolved. */
export declare function parseSetupMapping(value: unknown): SetupLocalMapping | null;
/**
 * Opaque occupancy keys for the applicable resources. The executor acquires the same claim.
 * Paths are folded to lower case on every platform: APFS and NTFS volumes are usually case-insensitive,
 * so `Projects/Demo` and `projects/demo` must collide. On a case-sensitive volume this only over-serializes.
 */
export declare function setupOccupancyResources(recipe: SetupRecipePlan, rootIdentity: string, rootPath?: string): SetupOccupancyResource[];
export declare function statfsFreeBytes(path: string): Promise<bigint | undefined>;
/**
 * Bounded subset of the Git config syntax. Anything outside it, any key that could run code or redirect
 * fetches, and an ambiguous origin are `unsafe`: the preview never adopts such a checkout.
 */
export declare function gitConfigOrigin(source: string): {
    origin?: string;
} | 'unsafe';
export declare function previewSetup(delivery: EnvironmentSetupDelivery, ctx: SetupHostContext): Promise<{
    preview: SetupPreview;
    local: SetupLocalFacts;
}>;
