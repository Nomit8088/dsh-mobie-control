import { type PersonalHostReply, type PersonalHostRequest } from '@dsh-mobile/protocol';
import type { SessionControllerLike, SessionService } from './sessions.ts';
import type { WorkspaceService } from './workspaces.ts';
import type { TaskAgentLike, TaskSessionLike } from './task-cordis-host.ts';
import { type PersonalGrant } from './personal-workspace.ts';
import type { BotDshRequestScope } from './bot-dsh-transport.ts';
/** Preserve the tuple used by the owner panel and persisted personal intents. */
export declare function personalHostScope(scope: Pick<BotDshRequestScope, 'accountId' | 'nodeId' | 'hostId' | 'grantEpoch'>): string;
export interface PersonalHostDeps {
    sessions: SessionService;
    controller: SessionControllerLike;
    workspaces: WorkspaceService;
    agent(id: string): TaskAgentLike | undefined;
    agents?(): readonly TaskAgentLike[];
    jobs(id?: string): readonly Record<string, unknown>[] | undefined;
    pending(id: string): boolean;
    approval(session: TaskSessionLike): boolean;
    flush(session: TaskSessionLike): Promise<boolean | void> | undefined;
    /** Read-only fallback matching CET-055 personal dispatch `sendRequestId` to its exact `rpcId` & `textDigest`. */
    lookupConfigIntent?(sendRequestId: string, sessionId: string, environmentIdentity: string): {
        rpcId: string;
        digest: string;
    } | undefined;
    authorize(): void;
}
/** Durable intent precedes the host call. Losing the response never grants another create or send. */
export declare class PersonalHost {
    private readonly db;
    private readonly dispatching;
    constructor(dataDir: string);
    close(): void;
    private reserve;
    control(scope: string, grant: PersonalGrant, request: Exclude<PersonalHostRequest, {
        action: 'discover';
    }>, deps: PersonalHostDeps): Promise<PersonalHostReply>;
}
