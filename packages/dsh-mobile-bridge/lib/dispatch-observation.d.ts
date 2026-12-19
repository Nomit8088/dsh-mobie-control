import { type DshObserveReply, type DshObserveRequest } from '@dsh-mobile/protocol';
import type { BotDshRequestScope } from './bot-dsh-transport.ts';
import type { TaskAgentLike, TaskSessionLike } from './task-cordis-host.ts';
export declare function dispatchRpcId(scope: BotDshRequestScope, requestId: string): string;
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
    reserve(scope: BotDshRequestScope, request: DshObserveRequest, text: string, host: Host): Promise<void>;
    read(scope: BotDshRequestScope, request: unknown, host: Host): Promise<DshObserveReply>;
}
export {};
