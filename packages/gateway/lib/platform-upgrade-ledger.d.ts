import { type UpgradeAgentAccept, type UpgradeAgentPull, type UpgradeAgentPullResult, type UpgradeAgentRegister, type UpgradeAgentReport } from '@dsh-mobile/protocol';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import { type PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformVersionInventory } from './platform-version.ts';
export interface UpgradeAgent {
    agentId: string;
    nodeId: string;
    fingerprint: string;
    status: 'pending' | 'approved' | 'revoked';
    authEpoch: number | null;
    online: boolean;
    authorized: boolean;
    lastSeenAt: number | null;
    currentVersion: string | null;
    currentReference: string | null;
    buildReference: string | null;
}
export type UpgradePhase = 'awaiting-confirmation' | 'queued' | 'accepted' | 'cancel-requested' | 'expired' | 'resolved' | UpgradeAgentReport['phase'];
export type UpgradeEvent = {
    seq: number;
    at: number;
    actor: string;
    phase: UpgradePhase;
    errorCode: string | null;
    detail: string | null;
};
export interface UpgradeOperation extends UpgradeAgentAccept, UpgradeAgentPull {
    actor: string;
    targetProduct: 'bot-runtime';
    expectedTargetRevision: number;
    phase: UpgradePhase;
    confirmationDigest: string;
    intentDelivered: boolean;
    rollbackReference: string | null;
    errorCode: string | null;
    resolutionNote: string | null;
    resolvedBy: string | null;
    evidenceDigest: string | null;
    observedVersion: string | null;
    observedReference: string | null;
    actualVersion: string | null;
    actualReference: string | null;
    actualBuildReference: string | null;
    preflightExpiresAt: number;
    intentExpiresAt: number | null;
    lastReportSeq: number;
    lastReportAt: number | null;
    createdAt: number;
    confirmedAt: number | null;
    startedAt: number | null;
    updatedAt: number;
    finishedAt: number | null;
    events: UpgradeEvent[];
}
export interface UpgradeSnapshot {
    agents: UpgradeAgent[];
    operations: UpgradeOperation[];
}
type Binding = Pick<UpgradeAgent, 'agentId' | 'nodeId' | 'fingerprint'>;
type Target = {
    targetProduct: string;
    targetId: string;
    releaseId: string;
};
type Confirmation = Target & {
    operationId: string;
    confirmationDigest: string;
};
type Resolution = {
    operationId: string;
    observedVersion: string;
    observedReference: string;
    note: string;
    evidenceDigest: string;
};
/** The caller checks credentials and revalidates the principal in the same transaction as the mutation. */
export declare class PlatformUpgradeLedger {
    private readonly store;
    private readonly versions;
    private readonly catalog;
    private readonly signing;
    constructor(store: PlatformStore, versions: PlatformVersionInventory, catalog: PlatformReleaseCatalog | undefined, signing: PlatformSigning);
    agent(agentId: string): {
        publicKey: string;
        agentId: string;
        nodeId: string;
        fingerprint: string;
        status: "pending" | "approved" | "revoked";
        authEpoch: number | null;
        online: boolean;
        authorized: boolean;
        lastSeenAt: number | null;
        currentVersion: string | null;
        currentReference: string | null;
        buildReference: string | null;
    } | undefined;
    snapshot(): UpgradeSnapshot;
    private load;
    private active;
    detail(operationId: string): UpgradeOperation;
    register(input: UpgradeAgentRegister): {
        executorId: string;
        targetId: string;
        status: "pending" | "approved" | "revoked";
        authEpoch: number | null;
    };
    approve(actor: string, input: Binding): {
        agentId: string;
        nodeId: string;
        fingerprint: string;
        status: "pending" | "approved" | "revoked";
        authEpoch: number | null;
        online: boolean;
        authorized: boolean;
        lastSeenAt: number | null;
        currentVersion: string | null;
        currentReference: string | null;
        buildReference: string | null;
    };
    revoke(actor: string, input: Binding): {
        agentId: string;
        nodeId: string;
        fingerprint: string;
        status: "pending" | "approved" | "revoked";
        authEpoch: number | null;
        online: boolean;
        authorized: boolean;
        lastSeenAt: number | null;
        currentVersion: string | null;
        currentReference: string | null;
        buildReference: string | null;
    };
    private bind;
    private revision;
    private inspect;
    preflight(actor: string, target: Target): {
        checks: {
            online: boolean;
            executorOnline: boolean;
            capability: boolean;
            authorized: boolean;
            idle: boolean;
            busyReasons: never[];
            compatibility: boolean;
            artifact: boolean;
            offlineSignature: boolean;
            noActiveOperation: boolean;
        };
        actor: string;
        targetProduct: "bot-runtime";
        expectedTargetRevision: number;
        phase: UpgradePhase;
        confirmationDigest: string;
        intentDelivered: boolean;
        rollbackReference: string | null;
        errorCode: string | null;
        resolutionNote: string | null;
        resolvedBy: string | null;
        evidenceDigest: string | null;
        observedVersion: string | null;
        observedReference: string | null;
        actualVersion: string | null;
        actualReference: string | null;
        actualBuildReference: string | null;
        preflightExpiresAt: number;
        intentExpiresAt: number | null;
        lastReportSeq: number;
        lastReportAt: number | null;
        createdAt: number;
        confirmedAt: number | null;
        startedAt: number | null;
        updatedAt: number;
        finishedAt: number | null;
        events: UpgradeEvent[];
        operationId: string;
        executorId: string;
        targetId: string;
        releaseId: string;
        expectedAuthEpoch: number;
        targetVersion: string;
        targetReference: string;
        targetSha256: string;
        currentVersion: string;
        currentReference: string;
        buildReference: string;
    };
    private recheck;
    confirm(actor: string, input: Confirmation): UpgradeOperation;
    cancel(actor: string, { operationId }: {
        operationId: string;
    }): UpgradeOperation;
    resolve(actor: string, { operationId, observedVersion, observedReference, note, evidenceDigest }: Resolution): UpgradeOperation;
    private authorize;
    private signedIntent;
    pull({ executorId, targetId, ...facts }: UpgradeAgentPull & {
        executorId: string;
        targetId: string;
    }): UpgradeAgentPullResult;
    private delivered;
    accept(input: UpgradeAgentAccept): {
        operationId: string;
        phase: UpgradePhase;
        lastReportSeq: number;
    };
    private matches;
    report(input: UpgradeAgentReport): {
        operationId: string;
        phase: UpgradePhase;
        lastReportSeq: number;
    };
    private expire;
    recover(): void;
    private event;
    private transition;
}
export {};
