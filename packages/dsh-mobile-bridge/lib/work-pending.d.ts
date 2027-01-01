import { type DshWorkPending } from '@dsh-mobile/protocol';
import type { PendingManager } from './pending.ts';
import type { CordisEventTrace, CordisSessionEventLike, TaskSessionLike } from './task-cordis-host.ts';
/** The caller has verified exclusive ownership, the original send, live agent and environment. */
export declare function workPending(manager: Pick<PendingManager, 'list' | 'reminderCurrent'>, session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace, workspaceId: string, now: number): DshWorkPending[] | undefined;
