import type { SkillVerifyContext } from './skill-sign.ts';
export declare const CAP_ENVIRONMENTS_V1 = "environments/v1";
export declare const ENVIRONMENT_HEADER = "x-cetus-environments";
export declare const ENVIRONMENT_TTL = 300000;
export declare const ENVIRONMENT_NODE_LIST_PATH = "/api/v1/bot-nodes/resources/environments/list";
export declare const ENVIRONMENT_PATHS: {
    readonly save: "/api/v1/me/resources/environments/save";
    readonly list: "/api/v1/me/resources/environments/list";
    readonly plan: "/api/v1/bridge/resources/environments/plan";
    readonly report: "/api/v1/bridge/resources/environments/report";
    readonly nodeList: "/api/v1/bot-nodes/resources/environments/list";
};
export declare const ENVIRONMENT_CHECKS: readonly ["volume", "path", "workspace", "git", "repoIdentity", "versionMatch", "branch", "worktree", "python", "poetry", "uv", "task", "privateDependencies", "testConfig", "testDb", "gitlabAuth", "glab", "suiteEvidence"];
export type EnvironmentCheckName = typeof ENVIRONMENT_CHECKS[number];
type Action = 'inspect' | 'test' | 'deliver';
type State = 'ready' | 'blocked' | 'unknown';
type Platform = 'darwin' | 'win32' | 'linux';
export interface EnvironmentTemplate {
    templateId: string;
    revision: number;
    projectId: string;
    versionFamily: string;
    platforms: Platform[];
    requirements: Record<Action, EnvironmentCheckName[]>;
}
export interface EnvironmentHost {
    hostId: string;
    revision: number;
    platform: Platform;
    arch: string;
    roots: {
        ref: string;
        path?: string;
    }[];
    worktreeRootRef: string;
    maxParallel: number;
    maxWriters: number;
}
export interface EnvironmentInstance {
    instanceId: string;
    revision: number;
    hostId: string;
    projectId: string;
    workspaceId: string;
    repoKey: string;
    rootRef: string;
    templateId: string;
    runtime: 'native' | 'native-rosetta' | 'container' | 'none';
    pythonArch?: string;
    preferred: boolean;
    branch?: string;
}
export interface EnvironmentConfig {
    template: EnvironmentTemplate;
    host: EnvironmentHost;
    instance: EnvironmentInstance;
    environmentRevision: number;
}
export interface EnvironmentProbe {
    observedAt: number;
    checks: {
        name: EnvironmentCheckName;
        state: State;
        reason?: string;
        version?: string;
    }[];
    head?: string;
    branch?: string;
    dirty?: boolean;
}
export type EnvironmentReadiness = Record<Action, State> & {
    overall: State | 'partial';
};
export interface EnvironmentSummary {
    projectId: string;
    versionFamily: string;
    readiness: EnvironmentReadiness;
    missing: EnvironmentCheckName[];
}
export interface EnvironmentSummaryList {
    items: EnvironmentSummary[];
    nextCursor?: string;
}
export interface EnvironmentPlan extends EnvironmentConfig {
    accountId: string;
    hostEpoch: number;
    grantEpoch: number;
    policyRevision: number;
    issuedAt: number;
    expiresAt: number;
    probeSeq: number;
    configDigest: string;
}
export interface EnvironmentUnsigned {
    schemaVersion: 1;
    issuer: string;
    kid: string;
    purpose: 'host-environment-config';
    payload: EnvironmentPlan;
}
export type EnvironmentSigned = EnvironmentUnsigned & {
    signature: string;
};
type Page = {
    cursor?: string;
    limit?: number;
    projectId?: string;
    hostId?: string;
};
export type EnvironmentSave = {
    operationId: string;
    expectedRevision: number;
} & ({
    kind: 'template';
    value: Omit<EnvironmentTemplate, 'revision' | 'templateId'> & {
        templateId?: string;
    };
} | {
    kind: 'instance';
    value: Omit<EnvironmentInstance, 'revision' | 'instanceId'> & {
        instanceId?: string;
    };
} | {
    kind: 'host';
    value: Omit<EnvironmentHost, 'revision'>;
});
export interface EnvironmentRequests {
    save: EnvironmentSave;
    list: Page;
    nodeList: Page & {
        accountId: string;
        botId: string;
        spaceId: string;
        hostId: string;
        grantEpoch: number;
    };
    plan: {
        cursor?: string;
        sinceRevision?: number;
    };
    report: {
        operationId: string;
        instanceId: string;
        expectedRevision: number;
        probeSeq: number;
        configDigest: string;
        probe: EnvironmentProbe;
    };
}
export declare function environmentReadiness(requirements: EnvironmentTemplate['requirements'], checks: EnvironmentProbe['checks']): EnvironmentReadiness;
export declare function parseEnvironmentRequest<K extends keyof EnvironmentRequests>(method: K, value: unknown): EnvironmentRequests[K] | null;
export declare function isEnvironmentSummaryList(x: unknown): x is EnvironmentSummaryList;
export declare function environmentDigest(value: unknown): string;
/** A saved, internally consistent configuration. Shared with the P8 setup channel; never accepts unsaved values. */
export declare function isEnvironmentConfig(x: unknown): x is EnvironmentConfig;
export declare function environmentSigningBytes(value: EnvironmentUnsigned): Uint8Array<ArrayBufferLike>;
export declare function verifyEnvironmentConfig(input: unknown, ctx: SkillVerifyContext & {
    hostId: string;
    accountId: string;
    hostEpoch: number;
    grantEpoch: number;
    policyRevision: number;
}): EnvironmentPlan | null;
export {};
