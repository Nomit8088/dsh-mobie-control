import { type PersonalOperation, type PersonalRpc, type PersonalScope } from '@dsh-mobile/protocol';
import type { PersonalPeer } from '@dsh-mobile/protocol/personal-target';
import type { Bridge } from './bridge.ts';
type Deps = ReturnType<Bridge['personalDependencies']>;
type WorkbenchPeer = Pick<PersonalPeer, 'scope' | 'witness' | 'bindingId' | 'grantRev' | 'connectionId' | 'caps' | 'recheck' | 'emit'> & Partial<Pick<PersonalPeer, 'created' | 'commitCreated'>>;
export declare const WORKBENCH_CAPS: string[];
export declare function workbenchCaps(deps: Deps): string[];
/** Only for use on the local owner's management surface. Never expose this unscoped directory to a phone. */
export declare function workbenchCatalog(deps: Deps): Promise<{
    sessions: {
        sessionId: string;
        title: string | undefined;
        workspaceId: string | undefined;
        canSend: boolean;
        permission: string | undefined;
        canReadFiles: boolean;
        canApprove: boolean;
        canAnswer: boolean;
    }[];
    workspaces: {
        workspaceId: string;
        title: string;
        permission: string;
    }[];
}>;
export declare function prepareWorkbench(deps: Deps, scope: PersonalScope): Promise<string>;
export declare function createWorkbench(deps: Deps, peer: WorkbenchPeer): Promise<{
    request: (input: PersonalRpc, hostRequestId?: string) => Promise<unknown>;
    checkOperation: (operation: PersonalOperation, request?: PersonalRpc, confirmDecision?: (digest: string) => void) => Promise<void>;
    close: () => void;
}>;
export {};
