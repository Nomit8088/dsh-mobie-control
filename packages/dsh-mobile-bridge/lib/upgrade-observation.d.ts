import { type UpgradeObservation } from '@dsh-mobile/protocol';
import type { TaskAgentLike } from './task-cordis-host.ts';
/** Digest the installed package tree once at module load. It is not the registry tarball hash. */
export declare function bridgePackageReference(root: string): string | null;
export declare function bridgeObservation(input: {
    health: UpgradeObservation['health'];
    capabilities: readonly string[];
    mobile: boolean;
    bot: boolean;
    task: boolean;
    ownerReady: boolean;
    pending: readonly {
        kind: 'approval' | 'question';
    }[];
    agents(): TaskAgentLike[] | undefined;
    claims(): boolean | undefined;
    setupPreview: boolean;
}): UpgradeObservation;
