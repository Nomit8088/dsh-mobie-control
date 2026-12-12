import { type EnvironmentRequests, type EnvironmentSave } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformControl } from './platform-control.ts';
type HostActor = {
    hostId: string;
    keyFingerprint: string;
};
/** All entry points run inside the caller's authenticated platform transaction. */
export declare class PlatformEnvironments {
    private readonly store;
    private readonly signing;
    private readonly control;
    constructor(store: PlatformStore, signing: PlatformSigning, control: PlatformControl);
    private get db();
    private rows;
    private binding;
    private bound;
    private eligibleHosts;
    private authorizeTemplate;
    private write;
    save(actor: SkillActor, input: EnvironmentSave, now: number): any;
    private authority;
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
            missing: ("path" | "branch" | "volume" | "workspace" | "git" | "repoIdentity" | "versionMatch" | "worktree" | "python" | "poetry" | "uv" | "task" | "privateDependencies" | "testConfig" | "testDb" | "gitlabAuth" | "glab" | "suiteEvidence")[];
        }[];
        nextCursor?: string | undefined;
    };
}
export {};
