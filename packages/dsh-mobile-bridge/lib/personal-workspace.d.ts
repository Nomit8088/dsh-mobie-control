import { type PersonalHostRequest } from '@dsh-mobile/protocol';
import type { TaskSessionLike } from './task-cordis-host.ts';
import type { BridgeConfig } from './types.ts';
import type { WorkspaceService } from './workspaces.ts';
export type PersonalGrant = NonNullable<BridgeConfig['personalBot']>;
type Request = Extract<PersonalHostRequest, {
    action: 'workspace';
}>;
/** Check a cold target without activating it or using list metadata as evidence. */
export declare function dispatchEnvironment(workspaces: WorkspaceService, sessionId: string, session?: TaskSessionLike): Promise<import("./workspace-environment.ts").LocalEnvironment | undefined>;
export declare function personalWorkspace(grant: PersonalGrant, request: Request, workspaces: WorkspaceService, authorize: () => void): Promise<{
    workspaceId: string;
}>;
export {};
