import { type EnvironmentSetupDelivery, type SetupJournalReport, type SetupPreview, type SetupReason, type SetupStepId } from '@dsh-mobile/protocol';
import type { SetupHostContext } from './environment-setup-host.ts';
import { type SetupLocalFacts } from './environment-setup-journal.ts';
import { type SetupToolbox } from './environment-setup-toolbox.ts';
export type { SetupLocalFacts } from './environment-setup-journal.ts';
/**
 * Result of reporting the current receipt to Gateway. `continue`: run the next step. `cancel`: the owner
 * cancelled; roll back and stop. `stop`: Gateway withdrew authority or the approval expired; pause at the boundary
 * (reason approval-expired or authority-changed) and report it.
 * `offline`: not delivered (or the signed delivery expired); pause and resume from the journal later.
 */
export type SetupCheckpoint = 'continue' | 'cancel' | 'stop' | 'offline';
/** Tests only: simulate a crash by throwing. Errors propagate without any further journal write. */
export interface SetupExecutorHooks {
    afterIntent?(stepId: SetupStepId): void | Promise<void>;
    afterAction?(stepId: SetupStepId): void | Promise<void>;
    afterApplied?(stepId: SetupStepId): void | Promise<void>;
    /** After an exclusive mkdir, before the directory is recorded. */
    afterCreate?(path: string): void | Promise<void>;
    afterRollbackCheck?(path: string): void | Promise<void>;
}
export interface SetupExecutorDeps {
    ctx: SetupHostContext;
    journalDir: string;
    toolbox: SetupToolbox;
    preview(delivery: EnvironmentSetupDelivery, ctx: SetupHostContext): Promise<{
        preview: SetupPreview;
        local: SetupLocalFacts;
    }>;
    /** Live host authorization and epochs unchanged. Checked at every step boundary. */
    authority(): boolean | Promise<boolean>;
    /** Must answer `continue` before every step. A throw counts as `offline`. */
    checkpoint(report: SetupJournalReport): Promise<SetupCheckpoint>;
    now?(): number;
    signal?: AbortSignal;
    hooks?: SetupExecutorHooks;
}
/**
 * `persisted: false` means nothing was written, not even a journal, and `report` (if any) is synthetic.
 * `report: null` means the delivery was refused for this run (for example a different approval).
 */
export interface SetupRunResult {
    report: SetupJournalReport | null;
    persisted: boolean;
    reason?: SetupReason;
}
export interface SetupExecutor {
    run(delivery: EnvironmentSetupDelivery, checkpoint: SetupExecutorDeps['checkpoint']): Promise<SetupRunResult>;
}
/** Same run in the same process shares one execution; a cancel waits for it, then rolls back. */
export declare function runSetup(delivery: EnvironmentSetupDelivery, deps: SetupExecutorDeps): Promise<SetupRunResult>;
export declare function createSetupExecutor(deps: Omit<SetupExecutorDeps, 'checkpoint'>): SetupExecutor;
type LoginDeps = Pick<SetupExecutorDeps, 'ctx' | 'authority' | 'signal' | 'journalDir' | 'now'>;
/** Called only by the local host on an owner gesture. No login is started by a delivery or a poll. */
export declare function beginSetupLogin(d: EnvironmentSetupDelivery, deps: LoginDeps, resume: number): Promise<boolean>;
