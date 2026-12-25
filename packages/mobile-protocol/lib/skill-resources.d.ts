import { type PlatformErrorCode } from './platform.ts';
import type { SkillSigned } from './skill-sign.ts';
export declare const CAP_RESOURCES_V1 = "resources/v1";
/**
 * Personal library mode. A separate request header that older Gateways ignore. Gateway echoes it only while the mode is on,
 * and only then serves the `library` channel. Older peers keep every existing path and shape.
 */
export declare const CAP_SKILL_LIBRARY_V1 = "resources/library/v1";
export declare const SKILL_LIBRARY_HEADER = "x-cetus-skill-library";
export declare const SKILL_MAX_CHUNK_BYTES: number;
export declare function supportsSkillResources(local: unknown, peer: unknown): boolean;
export type SkillResourceKind = 'skill' | 'release' | 'candidate' | 'confirmation' | 'delivery' | 'upload' | 'operation' | 'space';
export declare function isSkillResourceId(value: unknown, kind: SkillResourceKind): value is string;
export declare function isSkillDigest(value: unknown): value is string;
export declare function skillCanonicalDigest(value: unknown): string;
export type SkillOwnerKind = 'builtin' | 'shared' | 'personal';
export type SkillRole = 'use' | 'suggest' | 'maintain';
export type SkillPublishMode = 'confirm' | 'auto';
export interface SkillGrant {
    subjectId: string;
    role: SkillRole;
    allowFork: boolean;
}
export type SkillTarget = {
    targetKind: 'host';
    targetId: string;
    accountId: string;
} | {
    targetKind: 'node';
    targetId: string;
    accountId: string;
    botId: string;
    spaceId: string;
};
interface SkillMetadata {
    slug: string;
    name: string;
    description: string;
}
export interface SkillNew extends SkillMetadata {
    ownerKind: SkillOwnerKind;
    ownerId: string;
    targets: SkillTarget[];
}
export interface SkillFile {
    path: string;
    bytes: number;
    digest: string;
}
export interface SkillManifest extends SkillMetadata {
    schema: 1;
    version: string;
    executors: ('bot' | 'dsh')[];
    requiredConnectors: string[];
    requiresSkills: string[];
    resources: string[];
    platforms: ('windows' | 'darwin' | 'linux')[];
    modelInvocable: boolean;
    files: SkillFile[];
}
/** Skill manifest descriptions follow DSH, which has no Bot display limit. Bot frames show at most 320 characters. */
export declare const SKILL_MAX_DESCRIPTION = 1024;
export declare function isSkillDescription(v: unknown): v is string;
export declare function isSkillResourceName(v: unknown): v is string;
export declare function isSkillGrant(v: unknown): v is SkillGrant;
export declare function isSkillTarget(v: unknown): v is SkillTarget;
export declare function isSkillNew(v: unknown): v is SkillNew;
export declare function isSkillVersion(v: unknown): v is string;
/** Top-level files and directories a skill bundle may carry. Shared by the manifest check and the packer. */
export declare const SKILL_ROOT_FILES: readonly ["SKILL.md", "manifest.yaml", "README.md"];
export declare const SKILL_DIRECTORIES: readonly ["references", "templates", "scripts", "agents", "assets"];
export declare function isSkillManifest(v: unknown): v is SkillManifest;
export interface SkillDependencyContext {
    executor: SkillManifest['executors'][number];
    platform: SkillManifest['platforms'][number];
    invocation: 'user' | 'model';
}
/** Input is the current authorized selection for one target. A slug never substitutes for a missing ID. */
export declare function resolveSkillDependencies(root: string, entries: readonly {
    skillId: string;
    manifest: SkillManifest;
}[], ctx: SkillDependencyContext): {
    skillIds: string[];
    requiredConnectors: string[];
    resources: string[];
} | null;
interface Write {
    operationId: string;
}
interface Edit extends Write {
    expectedRevision: number;
}
interface Configuration {
    skillId: string;
    grants: SkillGrant[];
    targets: SkillTarget[];
    publishMode: SkillPublishMode;
}
export type SkillRemoval = {
    skillId: string;
} & ({
    mode: 'local';
    targetId: string;
} | {
    mode: 'retire';
});
type Removal = SkillRemoval;
/** `ignore` skips one upstream release. `adopt` moves the fork baseline, fast-forwarding only an unmodified copy. */
export type SkillTrackDecision = 'ignore' | 'adopt';
export interface SkillTrack {
    skillId: string;
    upstreamReleaseId: string;
    decision: SkillTrackDecision;
}
/**
 * Personal library mode: executors change the manifest and create a release; `bots` are node targets. For a DSH-only skill
 * a node target only records that this Bot may start it on a computer. It never creates a delivery.
 */
export interface SkillKind {
    skillId: string;
    executors: SkillManifest['executors'];
    bots: Extract<SkillTarget, {
        targetKind: 'node';
    }>[];
}
type Preview = {
    action: 'publish' | 'reject';
    change: {
        candidateId: string;
    };
} | {
    action: 'configure';
    change: Configuration;
} | {
    action: 'rollback';
    change: {
        skillId: string;
        releaseId: string;
    };
} | {
    action: 'remove' | 'restore';
    change: Removal;
} | {
    action: 'track';
    change: SkillTrack;
} | {
    action: 'kind';
    change: SkillKind;
};
export type SkillReport = Write & {
    deliveryId: string;
    desiredRevision: number;
} & ({
    state: 'applied';
    releaseId: string;
    observedDigest: string;
} | {
    state: 'removed';
} | {
    state: 'failed';
    error: string;
    releaseId?: string;
} | {
    state: 'deferred' | 'unknown';
    releaseId?: string;
});
export interface SkillRequestMap {
    list: {
        ownerKind?: SkillOwnerKind;
        cursor?: string;
        limit?: number;
    };
    diff: {
        skillId: string;
        fromId: string;
        toId: string;
    };
    begin: Edit & {
        totalBytes: number;
        bundleDigest: string;
    } & ({
        skillId: string;
    } | {
        newSkill: SkillNew;
    });
    upload: Write & {
        uploadId: string;
        offset: number;
        chunk: string;
        chunkDigest: string;
    };
    candidate: Edit & {
        baseReleaseId?: string;
        uploadId: string;
        manifest: SkillManifest;
        manifestDigest: string;
    };
    preview: Edit & Preview;
    review: Edit & {
        candidateId: string;
        action: 'publish' | 'reject';
        changeDigest: string;
        confirmationId?: string;
    };
    configure: Edit & Configuration & {
        changeDigest: string;
        confirmationId?: string;
    };
    fork: Edit & {
        skillId: string;
        releaseId: string;
    };
    rollback: Edit & {
        skillId: string;
        releaseId: string;
        confirmationId: string;
    };
    remove: Edit & Removal & {
        confirmationId: string;
    };
    /** Clears the active removal record of the same mode and scope. A retired skill cannot be restored locally. */
    restore: Edit & Removal & {
        confirmationId: string;
    };
    track: Edit & SkillTrack & {
        confirmationId: string;
    };
    kind: Edit & SkillKind & {
        changeDigest: string;
        confirmationId: string;
    };
    /** Node only. Skills this node's Bots may start on a computer, with the owner's computers that installed them. */
    inventory: {
        targetId: string;
    };
    /** Library channel only. Redacted host skill-library diagnostic heartbeat (no paths, tokens, or file contents). */
    health: SkillLibraryHealthReport;
    /** `inspectDeliveryId` re-authorizes one known delivery, including an applied one, without moving the cursor. */
    plan: {
        targetId: string;
        sinceRevision: number;
        limit?: number;
        inspectDeliveryId?: string;
    };
    download: {
        deliveryId: string;
        releaseId: string;
        offset: number;
        length: number;
    };
    report: SkillReport;
    status: {
        method: SkillWriteMethod;
        operationId: string;
    };
}
export type SkillMethod = keyof SkillRequestMap;
export type SkillWriteMethod = Exclude<SkillMethod, 'list' | 'diff' | 'plan' | 'download' | 'status' | 'inventory' | 'health'>;
/** `library` is the host identity in personal library mode, on its own path prefix. */
export type SkillChannel = 'host' | 'node' | 'app' | 'admin' | 'library';
export declare const SKILL_CHANNEL_METHODS: Record<SkillChannel, readonly SkillMethod[]>;
export declare function skillMethodForPath(channel: SkillChannel, path: string): SkillMethod | null;
export declare function isSkillReport(value: unknown): value is SkillReport;
/** Channel comes from the verified transport. Gateway must still check ownership, target and current ACL. */
export declare function parseSkillRequest<M extends SkillMethod>(channel: SkillChannel, method: M, value: unknown): SkillRequestMap[M] | null;
export declare function isSkillRequest<M extends SkillMethod>(channel: SkillChannel, method: M, value: unknown): value is SkillRequestMap[M];
export interface SkillSummary extends SkillMetadata {
    ownerKind: SkillOwnerKind;
    ownerId: string;
    skillId: string;
    revision: number;
    publishMode: SkillPublishMode;
    role?: SkillRole;
    candidates?: {
        candidateId: string;
        state: 'pending' | 'conflict';
        version: string;
        baseReleaseId?: string;
    }[];
    currentReleaseId?: string;
    upstreamId?: string;
    baseReleaseId?: string;
    currentVersion?: string;
    /** Maintainers only. */
    grants?: SkillGrant[];
    /** Maintainers see every target. Other readers see only their own. */
    targets?: SkillTarget[];
    installs?: SkillInstallStatus[];
    /** Deletion revision of an active global retirement. */
    retiredRevision?: number;
    /** Whether the caller may fork the current release now. */
    canFork?: boolean;
    /** Maintainers only: newest published versions, for rollback. */
    releases?: SkillReleaseSummary[];
    /** Forks only. Unavailable means the upstream is no longer visible and nothing else is disclosed. */
    upstream?: SkillUpstream;
    /** Removal records visible to the caller, newest first: their own local uninstalls, and retirement. */
    removals?: SkillRemovalRecord[];
}
export interface SkillReleaseSummary {
    releaseId: string;
    version: string;
    createdAt: number;
}
export type SkillUpstream = {
    state: 'current' | 'available' | 'ignored';
    releaseId: string;
    version: string;
    modified: boolean;
} | {
    state: 'unavailable';
    modified: boolean;
};
export interface SkillRemovalRecord {
    mode: 'local' | 'retire';
    target?: SkillTarget;
    revision: number;
    removedAt: number;
    restoredAt?: number;
    restoreRevision?: number;
}
export type SkillInstallState = 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed' | 'revoked' | 'conflict';
export interface SkillInstallStatus {
    /** `desiredReleaseId` and `desiredVersion` are absent for a removal. */
    target: SkillTarget;
    desiredReleaseId?: string;
    desiredRevision: number;
    desiredVersion?: string;
    state: SkillInstallState;
    action?: 'install' | 'rollback' | 'remove';
    appliedReleaseId?: string;
    appliedVersion?: string;
    appliedRevision?: number;
    observedDigest?: string;
    error?: string;
}
export type SkillLibraryConfigState = 'disabled' | 'invalid' | 'valid';
export type SkillLibraryConfigIssue = 'private-root-missing' | 'user-root-not-absolute' | 'root-overlap' | 'platform-plane-missing' | 'control-disabled';
export type SkillLibraryGatewayState = 'unknown' | 'supported' | 'unsupported' | 'offline';
export interface SkillLibraryCounts {
    managed: number;
    conflict: number;
    unmanaged: number;
    excluded: number;
}
/** Redacted host personal-library health snapshot: status codes and counts only, never paths, tokens, or contents. */
export interface SkillLibraryHealthReport {
    enabled: boolean;
    configState: SkillLibraryConfigState;
    configIssue?: SkillLibraryConfigIssue;
    platformControlEnabled: boolean;
    takenOver: boolean;
    gateway: SkillLibraryGatewayState;
    revoked: boolean;
    paused?: string;
    toolRegistered: boolean;
    toolIssue?: string;
    approvalHookRegistered: boolean;
    nextAction: string;
    skillsCount?: SkillLibraryCounts;
    reportedAt: number;
}
export interface SkillLibraryHostHealth extends SkillLibraryHealthReport {
    hostId: string;
}
export declare function isSkillLibraryHealthReport(value: unknown): value is SkillLibraryHealthReport;
export declare function isSkillLibraryHostHealth(value: unknown): value is SkillLibraryHostHealth;
export declare function isSkillSummary(value: unknown): value is SkillSummary;
/** One page of `list`: at most 50 exact summaries with distinct skill IDs. */
export declare function isSkillListResponse(value: unknown): value is SkillResponseMap['list'];
export interface SkillDiff {
    files: {
        path: string;
        change: 'added' | 'modified' | 'removed';
    }[];
    scopeChanges: ('grants' | 'targets' | 'dependencies' | 'publishMode' | 'executors' | 'resources' | 'scripts' | 'metadata' | 'connectors' | 'platforms' | 'modelInvocable')[];
    before?: Omit<SkillManifest, 'files'>;
    after?: Omit<SkillManifest, 'files'>;
    targets?: SkillTarget[];
    configuration?: {
        previous: Configuration;
        proposed: Configuration;
    };
    dependencies?: {
        skillId: string;
        releaseId: string;
        revision: number;
    }[];
    /** Conflicts and fork updates: changes from the common base to the other side and to this side. */
    threeWay?: SkillThreeWay;
}
export interface SkillThreeWay {
    baseId?: string;
    theirsId: string;
    oursId: string;
    theirs: SkillDiff['files'];
    ours: SkillDiff['files'];
}
interface Revision {
    revision: number;
}
export interface SkillResponseMap {
    /**
     * `library: true` only when personal library mode is on and the request carried the library header.
     * Clients that cannot read response headers (the Android transport) use this instead of the echo.
     * `hostsHealth` carries redacted per-host personal-library diagnostics when available in library mode.
     */
    list: {
        items: SkillSummary[];
        nextCursor?: string;
        library?: true;
        hostsHealth?: SkillLibraryHostHealth[];
    };
    diff: SkillDiff;
    begin: Revision & {
        uploadId: string;
        maxChunkBytes: number;
        expiresAt: number;
    };
    upload: Revision & {
        nextOffset: number;
    };
    candidate: Revision & {
        skillId: string;
        candidateId: string;
        state: 'pending' | 'conflict';
    } | Revision & {
        skillId: string;
        candidateId: string;
        state: 'published';
        releaseId: string;
    };
    preview: Revision & {
        changeDigest: string;
        diff: SkillDiff;
        confirmationId: string;
        expiresAt: number;
    };
    review: Revision & ({
        state: 'published';
        releaseId: string;
    } | {
        state: 'rejected' | 'conflict';
    });
    configure: Revision;
    fork: Revision & {
        skillId: string;
        baseReleaseId: string;
    };
    rollback: Revision;
    remove: Revision & {
        state: 'uninstalled' | 'retired';
    };
    restore: Revision & {
        state: 'restored';
    };
    track: Revision & ({
        state: 'ignored';
    } | {
        state: 'adopted';
        releaseId?: string;
    });
    /** `releaseId` is present only when the executors changed and a new release was published. */
    kind: Revision & {
        releaseId?: string;
    };
    inventory: {
        items: SkillInventoryItem[];
    };
    health: {
        ok: true;
        reportedAt: number;
    };
    plan: {
        signedChanges: Exclude<SkillSigned, {
            purpose: 'skill-release';
        }>[];
        nextRevision: number;
        resetRequired: boolean;
        hasMore?: boolean;
        releases?: Extract<SkillSigned, {
            purpose: 'skill-release';
        }>[];
        inspection?: SkillInspection;
    };
    download: {
        bytes: string;
        eof: boolean;
    };
    report: Revision;
    status: SkillStatus;
}
/** A skill the node's Bots may start on one of the owner's computers. Status only: no artifact, no host path, no permit. */
export interface SkillInventoryItem {
    skillId: string;
    accountId: string;
    slug: string;
    name: string;
    description: string;
    version: string;
    requiredConnectors: string[];
    bots: {
        botId: string;
        spaceId: string;
    }[];
    hosts: {
        hostId: string;
        installed: boolean;
    }[];
}
export declare const SKILL_MAX_INVENTORY_ITEMS = 200;
export declare function isSkillInventoryResponse(value: unknown): value is SkillResponseMap['inventory'];
/** Returned only for `inspectDeliveryId`. Authenticated, unsigned. Signatures still bind the artifact and target. */
export interface SkillInspection {
    ownerKind: SkillOwnerKind;
    state: 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed';
}
export type SkillReceipt = {
    [M in SkillWriteMethod]: {
        method: M;
        operationId: string;
        parameterDigest: string;
        result: SkillResponseMap[M];
    };
}[SkillWriteMethod];
export type SkillErrorCode = PlatformErrorCode | 'scope/denied' | 'capability/unavailable' | 'target/changed' | 'result/unknown';
export type SkillStatus = {
    state: 'pending' | 'unknown' | 'cancelled';
} | {
    state: 'failed';
    error: SkillErrorCode;
} | {
    state: 'succeeded';
    receipt: SkillReceipt;
};
/** The exact result of one write method, as returned directly or wrapped in a receipt. */
export declare function isSkillWriteResult<M extends SkillWriteMethod>(method: M, value: unknown): value is SkillResponseMap[M];
export declare function isSkillReceipt(value: unknown): value is SkillReceipt;
export declare function isSkillStatus(value: unknown, request: SkillRequestMap['status']): value is SkillStatus;
export {};
