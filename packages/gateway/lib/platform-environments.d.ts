import { type EnvironmentHost, type EnvironmentInstance, type EnvironmentRequests, type EnvironmentSave, type EnvironmentTemplate } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformControl } from './platform-control.ts';
type Records = {
    host: EnvironmentHost;
    template: EnvironmentTemplate;
    instance: EnvironmentInstance;
};
export type HostActor = {
    hostId: string;
    keyFingerprint: string;
};
export declare const environmentReceiptPath = "/api/v1/me/resources/environments/receipt";
export declare const setupReceiptPath = "/api/v1/me/resources/environments/setup/receipt";
export type SetupAction = 'prepare' | 'apply' | 'cancel' | 'resume' | 'attest';
type ReceiptQuery = {
    operationId: string;
    digest: string;
} & ({
    method: 'save';
} | {
    method: SetupAction;
    hostId: string;
    instanceId: string;
    runId?: string;
});
export declare function page<T>(items: T[], scope: string, input: {
    cursor?: string;
    limit?: number;
}, identity: (item: T) => string): {
    nextCursor?: string | undefined;
    items: T[];
};
/** All entry points run inside the caller's authenticated platform transaction. */
export declare class PlatformEnvironments {
    private readonly store;
    private readonly signing;
    private readonly control;
    constructor(store: PlatformStore, signing: PlatformSigning, control: PlatformControl);
    private get db();
    rows<K extends keyof Records>(account: string, kind: K, id?: string): Records[K][];
    binding(account: string, hostId: string, now: number): string;
    bound(account: string, id: string, binding: string): boolean;
    eligibleHosts(account: string, now: number, filter?: string): Map<string, string>;
    private authorizeTemplate;
    private operation;
    /** Absence is a snapshot, never a new operation. Never return a saved request, plan or approval token. */
    receipt(actor: SkillActor, query: ReceiptQuery, now: number): {
        receipt: any;
        operationId: string;
        digest: string;
        method: "save";
    } | {
        receipt: any;
        operationId: string;
        digest: string;
        method: SetupAction;
        hostId: string;
        instanceId: string;
        runId?: string;
    };
    write(subject: string, method: string, input: {
        operationId: string;
    }, apply: () => object, authorizeReplay?: (id: string) => void, replay?: (receipt: Record<string, unknown>) => object): any;
    save(actor: SkillActor, input: EnvironmentSave, now: number): any;
    authority(actor: HostActor, now: number): {
        a: string;
        binding: string;
        live: {
            endpointEpoch: number;
            grantEpoch: number;
            policyRevision: number;
            expiresAt: number;
        };
    };
    plan(actor: HostActor, input: EnvironmentRequests['plan'], now: number, generation: string): {
        items: import("@dsh-mobile/protocol").EnvironmentSigned[];
        nextCursor?: string | undefined;
    };
    report(actor: HostActor, input: EnvironmentRequests['report'], now: number): {
        result: any;
        contact: {
            generation: string;
            commit: () => void;
        } | undefined;
    };
    private observation;
    list(actor: SkillActor, input: EnvironmentRequests['list'], now: number): {
        nextCursor?: string | undefined;
        items: {
            kind: string;
            value: object;
        }[];
    };
    nodeList(actor: {
        nodeId: string;
        keyFingerprint: string;
    }, input: EnvironmentRequests['nodeList'], now: number): {
        items: {
            projectId: string;
            versionFamily: string;
            readiness: import("@dsh-mobile/protocol").EnvironmentReadiness;
            missing: ("path" | "task" | "branch" | "volume" | "workspace" | "git" | "repoIdentity" | "versionMatch" | "worktree" | "python" | "poetry" | "uv" | "privateDependencies" | "testConfig" | "testDb" | "gitlabAuth" | "glab" | "suiteEvidence")[];
        }[];
        nextCursor?: string | undefined;
    };
}
export {};
