import { type PersonalHostRequest } from '@dsh-mobile/protocol';
import type { BridgeConfig } from './types.ts';
import type { WorkspaceService } from './workspaces.ts';
export type PersonalGrant = NonNullable<BridgeConfig['personalBot']>;
type Request = Extract<PersonalHostRequest, {
    action: 'workspace';
}>;
export declare function personalWorkspace(grant: PersonalGrant, request: Request, workspaces: WorkspaceService, authorize: () => void): Promise<{
    workspaceId: string;
}>;
export {};
