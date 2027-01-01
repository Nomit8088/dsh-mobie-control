import { type DshObserveReply, type DshObserveRequest, type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { BotDshRequestScope } from './bot-dsh-transport.ts';
import type { CordisEventTrace, CordisSessionEventLike, TaskAgentLike, TaskSessionLike } from './task-cordis-host.ts';
import { type WorkTimeline } from './work-observation.ts';
import type { LocalEnvironment } from './workspace-environment.ts';
export declare function dispatchRpcId(scope: Pick<BotDshRequestScope, 'accountId' | 'nodeId'>, requestId: string): string;
interface Host {
    resolve(id: string): Promise<unknown>;
    agent(id: string): TaskAgentLike | undefined;
    flush(session: TaskSessionLike): Promise<boolean | void> | undefined;
}
/** Only the signed origin can read a send. An absent row never authorizes searching by session. */
export declare class DispatchObservation {
    private readonly db;
    constructor(dir: string);
    close(): void;
    reserve(scope: BotDshRequestScope, request: DshObserveRequest, text: string, host: Host, environment?: LocalEnvironment): Promise<void>;
    read(scope: BotDshRequestScope, request: unknown, host: Host, work?: {
        workspaceId: string;
        detail?: true;
        verifyVisible(): Promise<void>;
        authorize(session: TaskSessionLike, identity: string): WorkTimeline;
        pending?(session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace): DshWorkObserveRecord['pending'];
        settlementRoot?(session: TaskSessionLike): string | undefined;
    }): Promise<DshObserveReply>;
}
export {};
