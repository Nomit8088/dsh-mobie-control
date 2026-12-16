import { type EnvironmentSetupDelivery, type SetupJournalReport, type SetupPreview, type SetupReason } from '@dsh-mobile/protocol';
import type { SetupHostContext, SetupLocalMapping, SetupOccupancy, SetupWorkspaceRegistry } from './environment-setup-host.ts';
import type { SetupVerificationDelivery, SetupVerificationDeps, SetupLocalEvidence } from './environment-setup-verification.ts';
import type { EnvironmentChannel } from './platform-environments.ts';
export type SetupControl = 'continue' | 'cancel' | 'stop' | 'offline';
/** Execution is injected. Production wiring passes none, so approved runs are never executed by this build. */
export interface SetupExecutorPort {
    run(delivery: EnvironmentSetupDelivery, checkpoint: (journal: SetupJournalReport) => Promise<SetupControl>): Promise<{
        report: SetupJournalReport | null;
        persisted: boolean;
        reason?: SetupReason;
    }>;
}
export interface SetupSyncDeps {
    /** The owner's environment mapping file; only its `roots` and `setup` sections are read here. */
    mappingFile: string;
    parseMapping(value: unknown): SetupLocalMapping | null;
    preview(delivery: EnvironmentSetupDelivery, ctx: SetupHostContext): Promise<{
        preview: SetupPreview;
    }>;
    workspaces: SetupWorkspaceRegistry;
    occupancy: SetupOccupancy;
    executor?: SetupExecutorPort;
    host?: Pick<SetupHostContext, 'platform' | 'arch' | 'freeBytes' | 'rosetta'>;
}
/** Local, explicit second action only. Never send owner credentials, process data or a local journal. */
export declare function sealAndReportSetup(channel: EnvironmentChannel, delivery: SetupVerificationDelivery, deps: SetupVerificationDeps, evidence: SetupLocalEvidence, revision: string): Promise<boolean>;
/** Local host console only. No transport method exposes the dialog or accepts an owner identity. */
export declare function inspectSetupOnHost(channel: EnvironmentChannel, deps: SetupVerificationDeps, runId: string, revision: string, dialog: {
    question(prompt: string): Promise<string>;
}): Promise<string>;
/** One serial sweep. A delivery is used only while the host authority it was signed for is unchanged. */
export declare function syncEnvironmentSetup(channel: EnvironmentChannel, deps: SetupSyncDeps): Promise<void>;
export declare function startEnvironmentSetup(channel: EnvironmentChannel, deps: SetupSyncDeps): () => Promise<void>;
