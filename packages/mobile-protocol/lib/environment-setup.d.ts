import { type EnvironmentConfig } from './environments.ts';
import type { SkillVerifyContext } from './skill-sign.ts';
export declare const CAP_ENVIRONMENT_SETUP_V1 = "environment-setup/v1";
export declare const ENVIRONMENT_SETUP_HEADER = "x-cetus-environment-setup";
export declare const ENVIRONMENT_SETUP_PURPOSE = "host-environment-setup";
export declare const ENVIRONMENT_SETUP_PATHS: {
    readonly prepare: "/api/v1/me/resources/environments/setup/prepare";
    readonly apply: "/api/v1/me/resources/environments/setup/apply";
    readonly status: "/api/v1/me/resources/environments/setup/status";
    readonly cancel: "/api/v1/me/resources/environments/setup/cancel";
    readonly resume: "/api/v1/me/resources/environments/setup/resume";
    readonly attest: "/api/v1/me/resources/environments/setup/attest";
    readonly evidence: "/api/v1/bridge/resources/environments/setup/evidence";
    readonly plan: "/api/v1/bridge/resources/environments/setup/plan";
    readonly report: "/api/v1/bridge/resources/environments/setup/report";
};
/** A preview older than this cannot be approved. */
export declare const SETUP_PREVIEW_TTL = 600000;
/** Re-observe locally after expiry. This never expires a resource claim. */
export declare const SETUP_EVIDENCE_TTL = 120000;
/** Upper bound of one approval. A longer run needs a new preview and approval. */
export declare const SETUP_APPROVAL_MAX_TTL = 3600000;
export declare const SETUP_APPROVAL_MIN_TTL = 60000;
/** One signed delivery. Execution renews it between steps; the approval bounds the whole run. */
export declare const SETUP_DELIVERY_TTL = 300000;
export declare const SETUP_STEP_IDS: readonly ["precheck", "tools", "repository", "runtime", "dependencies", "workspace", "selfcheck"];
export type SetupStepId = typeof SETUP_STEP_IDS[number];
export declare const SETUP_ACTIONS: {
    readonly precheck: "verify-host";
    readonly tools: "ensure-tools";
    readonly repository: "clone-repository";
    readonly runtime: "create-environment";
    readonly dependencies: "sync-dependencies";
    readonly workspace: "register-workspace";
    readonly selfcheck: "verify-environment";
};
export type SetupAction = typeof SETUP_ACTIONS[SetupStepId];
export type SetupToolName = 'git' | 'uv' | 'poetry' | 'task';
export type SetupScope = 'inspect' | 'test';
type SetupPlatform = 'darwin' | 'win32';
interface RecipeDefinition {
    revision: number;
    platform: SetupPlatform;
    arches: readonly string[];
    runtime: 'native' | 'native-rosetta';
    manager: 'uv' | 'poetry';
    python: string;
    pythonArch?: 'x64';
    lockfile: 'uv.lock' | 'poetry.lock';
}
/** The whole catalog. Adding or changing a recipe is a protocol change reviewed like any other. */
export declare const SETUP_RECIPES: Readonly<Record<string, Readonly<RecipeDefinition>>>;
export declare const SETUP_RECIPE_IDS: string[];
/** Risks shown in the preview. `ack` must be confirmed explicitly; `blocks` can never be approved. */
export declare const SETUP_RISKS: {
    readonly 'creates-directories': {
        readonly ack: false;
        readonly blocks: false;
    };
    readonly 'network-access': {
        readonly ack: true;
        readonly blocks: false;
    };
    readonly 'login-may-be-required': {
        readonly ack: false;
        readonly blocks: false;
    };
    readonly 'private-index-manual': {
        readonly ack: false;
        readonly blocks: false;
    };
    readonly 'rosetta-runtime': {
        readonly ack: true;
        readonly blocks: false;
    };
    readonly 'shared-registry': {
        readonly ack: true;
        readonly blocks: false;
    };
    readonly 'disk-unknown': {
        readonly ack: false;
        readonly blocks: false;
    };
    readonly 'staged-tool': {
        readonly ack: true;
        readonly blocks: false;
    };
    readonly 'manual-registration': {
        readonly ack: false;
        readonly blocks: false;
    };
    readonly 'disk-insufficient': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'target-not-empty': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'target-indirect': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'volume-changed': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'environment-mismatch': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'source-changed': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'existing-environment': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'occupancy-unknown': {
        readonly ack: false;
        readonly blocks: true;
    };
    readonly 'resource-busy': {
        readonly ack: false;
        readonly blocks: true;
    };
};
export type SetupRiskCode = keyof typeof SETUP_RISKS;
export declare const SETUP_MANUAL_ITEMS: readonly ["git-login", "private-index", "workspace-registration", "local-mapping", "test-services", "delivery-login", "install-tool"];
export type SetupManualItem = typeof SETUP_MANUAL_ITEMS[number];
export declare const SETUP_REASONS: readonly ["not-required", "source-only", "platform-mismatch", "arch-mismatch", "runtime-mismatch", "volume-missing", "volume-changed", "path-denied", "target-not-empty", "target-indirect", "target-present", "existing-environment", "repo-mismatch", "source-changed", "tool-missing", "interpreter-missing", "digest-mismatch", "disk-insufficient", "login-required", "registration-unavailable", "resource-busy", "occupancy-unknown", "mapping-missing", "environment-mismatch", "authority-changed", "approval-expired", "preview-changed", "cancelled", "external-change", "outcome-unknown", "step-failed", "offline", "not-observed"];
export type SetupReason = typeof SETUP_REASONS[number];
export declare const SETUP_ROLLBACK_BOUNDARY: readonly ["created-by-run-only", "existing-untouched", "shared-untouched", "workspace-registration-manual", "no-system-install", "no-database-init", "no-privilege-escalation"];
export interface SetupSource {
    kind: 'tool' | 'repository' | 'interpreter' | 'lockfile' | 'package-index' | 'workspace-registry';
    name: string;
    version?: string;
    arch?: string;
    repoKey?: string;
    branch?: string;
}
export interface SetupResource {
    ref: string;
    path: string;
    access: 'read' | 'create' | 'modify';
    shared: boolean;
}
export interface SetupStep {
    stepId: SetupStepId;
    seq: number;
    action: SetupAction;
    applicable: boolean;
    notApplicable?: SetupReason;
    sources: SetupSource[];
    resources: SetupResource[];
    diskImpact: {
        estimate: 'none' | 'bounded' | 'unknown';
        bytes?: number;
    };
    prerequisites: SetupStepId[];
    manual: SetupManualItem[];
    rollback: 'none' | 'remove-created' | 'manual';
}
export interface SetupRequest {
    recipeId: string;
    scope: SetupScope;
    target: {
        relativePath: string;
    };
}
export interface SetupRecipePlan {
    recipeId: string;
    recipeRevision: number;
    scope: SetupScope;
    instanceId: string;
    projectId: string;
    versionFamily: string;
    hostId: string;
    workspaceId: string;
    platform: SetupPlatform;
    arch: string;
    runtime: 'native' | 'native-rosetta';
    manager: 'uv' | 'poetry';
    python: {
        version: string;
        arch: string;
    };
    tools: SetupToolName[];
    target: {
        rootRef: string;
        relativePath: string;
    };
    repoKey: string;
    branch?: string;
    steps: SetupStep[];
    risks: SetupRiskCode[];
    manual: SetupManualItem[];
    notApplicable: SetupStepId[];
    rollbackBoundary: typeof SETUP_ROLLBACK_BOUNDARY[number][];
}
/** 1-4 plain segments below the instance root. No traversal, drive, separator variants, Git metadata or setup state. */
export declare function isSetupRelativePath(x: unknown): x is string;
export declare const SETUP_TOOLS_DIR = ".cetus-setup/tools";
export declare const SETUP_VENV_DIR = ".venv";
/**
 * Deterministic. Returns null when the recipe does not fit the saved configuration.
 * Bridge rejects a delivery whose plan differs in any field from its own derivation.
 */
export declare function buildSetupRecipe(config: EnvironmentConfig, request: SetupRequest): SetupRecipePlan | null;
export declare function setupRecipeDigest(input: {
    request: SetupRequest;
    recipe: SetupRecipePlan;
    configDigest: string;
    environmentRevision: number;
}): string;
export declare const SETUP_PREVIEW_STATUS: readonly ["present", "absent", "blocked", "manual", "unknown", "not-applicable"];
export type SetupPreviewStatus = typeof SETUP_PREVIEW_STATUS[number];
export interface SetupPreviewStep {
    stepId: SetupStepId;
    status: SetupPreviewStatus;
    reason?: SetupReason;
    manual?: SetupManualItem[];
    source?: 'host' | 'staged' | 'existing' | 'new';
    version?: string;
}
export interface SetupPreview {
    runId: string;
    recipeDigest: string;
    observedAt: number;
    steps: SetupPreviewStep[];
    risks: SetupRiskCode[];
    disk: 'sufficient' | 'insufficient' | 'unknown';
    /** `disabled` means this host only previews. Gateway must not approve such a run. */
    executor: 'enabled' | 'disabled';
    /** Salted with runId by the host. Changes whenever any local fact behind the preview changes. */
    factsDigest: string;
}
/** Stable across re-previews of unchanged facts; observedAt is excluded on purpose. */
export declare function setupPreviewDigest(p: Omit<SetupPreview, 'observedAt'> & {
    observedAt?: number;
}): string;
export declare function setupPreviewBlocked(p: Pick<SetupPreview, 'steps' | 'risks' | 'disk'>): boolean;
export interface SetupApproval {
    approvalId: string;
    runId: string;
    recipeDigest: string;
    previewDigest: string;
    configDigest: string;
    /** Stable authority only. Each delivery signs the current policy revision, so routine renewal never voids an approval. */
    accountId: string;
    hostId: string;
    hostEpoch: number;
    grantEpoch: number;
    environmentRevision: number;
    approvedAt: number;
    expiresAt: number;
    acknowledgements: SetupRiskCode[];
}
export declare const SETUP_STEP_STATES: readonly ["pending", "running", "done", "skipped", "failed", "needs-verification", "waiting-login", "waiting-manual", "cancelled", "rolled-back", "rollback-skipped"];
export type SetupStepState = typeof SETUP_STEP_STATES[number];
export interface SetupStepReceipt {
    stepId: SetupStepId;
    state: SetupStepState;
    attempt: number;
    updatedAt: number;
    reason?: SetupReason;
    created?: boolean;
    version?: string;
    workspaceId?: string;
}
/** Host-side run states. Gateway adds `awaiting-preview`, `previewed`, `approved`, `cancel-requested`, `expired`, `superseded`. */
export declare const SETUP_HOST_STATES: readonly ["running", "paused", "waiting-login", "waiting-manual", "needs-verification", "succeeded", "failed", "rolling-back", "rolled-back", "cancelled", "revoked"];
export type SetupHostState = typeof SETUP_HOST_STATES[number];
export declare const SETUP_RUN_STATES: readonly ["awaiting-preview", "previewed", "blocked", "approved", "cancel-requested", "expired", "superseded", "abandoned", "running", "paused", "waiting-login", "waiting-manual", "needs-verification", "succeeded", "failed", "rolling-back", "rolled-back", "cancelled", "revoked"];
export type SetupRunState = typeof SETUP_RUN_STATES[number];
/** `failed` is final: the host has rolled back whatever it could prove, or nothing was ever written. */
export declare const SETUP_TERMINAL_STATES: readonly SetupRunState[];
export interface SetupJournalReport {
    journalSeq: number;
    state: SetupHostState;
    steps: SetupStepReceipt[];
}
export interface EnvironmentSetupDelivery {
    phase: 'preview' | 'execute' | 'cancel';
    runId: string;
    deliverySeq: number;
    accountId: string;
    hostEpoch: number;
    grantEpoch: number;
    policyRevision: number;
    issuedAt: number;
    expiresAt: number;
    config: EnvironmentConfig;
    configDigest: string;
    request: SetupRequest;
    recipe: SetupRecipePlan;
    recipeDigest: string;
    approval?: SetupApproval;
    /**
     * Execute only. Count of explicit owner resumes. A host waiting for login or manual work never retries by itself;
     * it continues only when this exceeds the count it has already consumed.
     */
    resume?: number;
    /** A previously acknowledged journal must never be recreated as a fresh execution. */
    journalRequired?: true;
}
export interface EnvironmentSetupUnsigned {
    schemaVersion: 1;
    issuer: string;
    kid: string;
    purpose: typeof ENVIRONMENT_SETUP_PURPOSE;
    payload: EnvironmentSetupDelivery;
}
export type EnvironmentSetupSigned = EnvironmentSetupUnsigned & {
    signature: string;
};
interface SetupEvidenceBinding {
    operationId: string;
    runId: string;
    hostId: string;
    instanceId: string;
    revision: string;
    evidenceId: string;
}
export interface EnvironmentSetupRequests {
    evidence: SetupEvidenceBinding & {
        recipeDigest: string;
        approvalId: string;
        journalSeq: number;
        lockGeneration: number;
        sealedAt: number;
        conclusion: 'stopped-verified';
    };
    attest: SetupEvidenceBinding & {
        confirmed: true;
    };
    prepare: {
        operationId: string;
        instanceId: string;
        expectedRevision: number;
        recipeId: string;
        scope: SetupScope;
        target: {
            relativePath: string;
        };
    };
    apply: {
        operationId: string;
        runId: string;
        recipeDigest: string;
        previewDigest: string;
        acknowledgements: SetupRiskCode[];
        ttlMs: number;
    };
    status: {
        runId?: string;
        instanceId?: string;
        cursor?: string;
        limit?: number;
    };
    cancel: {
        operationId: string;
        runId: string;
    };
    /** The owner finished the login or manual work a waiting run asked for. */
    resume: {
        operationId: string;
        runId: string;
    };
    plan: {
        cursor?: string;
    };
    report: {
        operationId: string;
        runId: string;
        deliverySeq: number;
        recipeDigest: string;
    } & ({
        phase: 'preview';
        preview: SetupPreview;
    } | {
        phase: 'execute' | 'cancel';
        approvalId: string;
        journal: SetupJournalReport;
    });
}
export declare function isSetupPreview(x: unknown): x is SetupPreview;
export declare function isSetupJournalReport(x: unknown): x is SetupJournalReport;
export declare function parseEnvironmentSetupRequest<K extends keyof EnvironmentSetupRequests>(method: K, value: unknown): EnvironmentSetupRequests[K] | null;
export declare function environmentSetupSigningBytes(value: EnvironmentSetupUnsigned): Uint8Array<ArrayBufferLike>;
export type EnvironmentSetupVerifyContext = SkillVerifyContext & {
    hostId: string;
    accountId: string;
    hostEpoch: number;
    grantEpoch: number;
    policyRevision: number;
};
/** Signature, live host authority, time window, catalog re-derivation and approval binding. Expiry of an approval is checked again per step. */
export declare function verifyEnvironmentSetupDelivery(input: unknown, ctx: EnvironmentSetupVerifyContext): EnvironmentSetupDelivery | null;
export {};
