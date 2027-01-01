import { type DshObserveRecord, type DshWorkObserveRecord, type TimelineTree } from '@dsh-mobile/protocol';
import type { CordisEventTrace, CordisSessionEventLike, TaskSessionLike } from './task-cordis-host.ts';
/** RC1 persists the canonical create path and complete read window in tool/result.meta. Neither leaves the host. */
export declare function checkedTextCreation(events: readonly CordisSessionEventLike[], trace: CordisEventTrace, record: DshObserveRecord, root: string, digest: string): DshWorkObserveRecord['settlement'];
export interface WorkTimeline {
    available(session: TaskSessionLike): boolean;
    stateOf(session: TaskSessionLike): {
        calls: {
            id: string;
            tree: string;
            receipt?: {
                version: number;
                tree: string;
                total: number;
                before: number;
                after: number;
            } | null;
        }[];
        view: {
            trees: TimelineTree[];
            activeTreeId: string | null;
            error: string | null;
        };
    };
}
/** traceTaskInput has already proven a unique RPC → inbox → claim → user message → completed turn. */
export declare function completedChecklist(session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace, timeline: WorkTimeline): DshWorkObserveRecord['checklist'];
