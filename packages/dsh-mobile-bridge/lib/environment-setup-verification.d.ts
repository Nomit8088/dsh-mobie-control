import { type EnvironmentSetupDelivery, type EnvironmentSetupRequests } from '@dsh-mobile/protocol';
import type { SetupHostContext } from './environment-setup-host.ts';
import { type SetupLockOwner } from './environment-setup-journal.ts';
export type SetupVerificationDelivery = EnvironmentSetupDelivery | (Pick<EnvironmentSetupDelivery, 'runId' | 'accountId' | 'hostEpoch' | 'grantEpoch' | 'config' | 'configDigest' | 'request' | 'recipe' | 'recipeDigest' | 'approval'> & {
    phase: 'verify';
});
/** Restart recovery deliberately cannot manufacture an executable or cancellable delivery. */
export declare function recoverSetupDelivery(journalDir: string, runId: string): Promise<SetupVerificationDelivery | null>;
type ProcessState = 'exited' | 'running' | 'unknown';
export interface SetupVerificationDeps {
    journalDir: string;
    ctx: SetupHostContext;
    /** Trusted local interaction only. Return the authenticated owner account, never an administrator alias. */
    localOwner(delivery: SetupVerificationDelivery, action: 'verify' | 'seal'): Promise<string | null>;
    /** Must cover the entire run including orphaned descendants. PID absence alone is unknown. */
    inspectExecutor(input: {
        runId: string;
        journalSeq: number;
        owners: SetupLockOwner[];
    }): Promise<{
        executor: ProcessState;
        descendants: ProcessState;
    }>;
}
export interface SetupLocalEvidence {
    state: 'stopped-verified';
    evidenceId: string;
    journalSeq: number;
    lockGeneration: number;
    verifiedAt: number;
    revision: string;
}
type Blocked = {
    state: 'blocked';
    reason: 'owner' | 'journal' | 'executor' | 'resources' | 'occupancy' | 'changed';
};
type Sealed = Omit<EnvironmentSetupRequests['evidence'], 'operationId'>;
export declare function verifySetupRunLocal(delivery: SetupVerificationDelivery, deps: SetupVerificationDeps, revision: string): Promise<SetupLocalEvidence | Blocked>;
export declare function sealSetupRunLocal(delivery: SetupVerificationDelivery, deps: SetupVerificationDeps, evidence: SetupLocalEvidence, revision: string): Promise<Sealed | null>;
export {};
