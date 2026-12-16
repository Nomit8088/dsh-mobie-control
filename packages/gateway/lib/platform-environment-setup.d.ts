import { type EnvironmentSetupRequests as Requests, type SetupJournalReport, type SetupRecipePlan, type SetupRequest } from '@dsh-mobile/protocol';
import { type HostActor, type PlatformEnvironments } from './platform-environments.ts';
import { type SkillActor } from './platform-skill-access.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
/** P8 setup runs. Entry points run inside the caller's authenticated platform transaction; prepare and status never reach a host. */
export declare class PlatformEnvironmentSetup {
    private readonly store;
    private readonly signing;
    private readonly control;
    private readonly environments;
    constructor(store: PlatformStore, signing: PlatformSigning, control: PlatformControl, environments: PlatformEnvironments);
    private get db();
    private run;
    private save;
    private config;
    /** The saved configuration still equals the snapshot the recipe was derived from. */
    private current;
    /** Live host authority of the owner, or null once the host is no longer an eligible, bound fixed owner host. */
    private live;
    /**
     * Time and configuration transitions of a run that has not reached the host's executor. A started run is left to
     * the host's receipts. Plain revocation is shown as derived state only, so a transient policy gap ends nothing.
     */
    private settle;
    private phase;
    private signal;
    prepare(actor: SkillActor, input: Requests['prepare'], now: number): any;
    apply(actor: SkillActor, input: Requests['apply'], now: number): any;
    cancel(actor: SkillActor, input: Requests['cancel'], now: number): any;
    /** The owner finished a login or manual step on the host. The next execute delivery carries the new count. */
    resume(actor: SkillActor, input: Requests['resume'], now: number): any;
    /** Routine plan polling changes deliverySeq and updatedAt without changing the facts the owner verified. */
    private verification;
    evidence(actor: HostActor, input: Requests['evidence'], now: number): {
        result: any;
        contact: {
            generation: string;
            commit: () => void;
        };
    };
    attest(actor: SkillActor, input: Requests['attest'], now: number): any;
    status(actor: SkillActor, input: Requests['status'], now: number): {
        available?: {
            recipes: never[];
            environmentRevision?: undefined;
        } | {
            environmentRevision: number;
            recipes: {
                recipeId: string;
                scopes: ("inspect" | "test")[];
            }[];
        } | undefined;
        nextCursor?: string | undefined;
        items: {
            derived: {
                reason?: string | undefined;
                authority: string;
                approvable: boolean;
            };
            resume?: number | undefined;
            journal?: SetupJournalReport | undefined;
            approval?: {
                approvalId: string;
                approvedAt: number;
                expiresAt: number;
                acknowledgements: ("creates-directories" | "network-access" | "login-may-be-required" | "private-index-manual" | "rosetta-runtime" | "shared-registry" | "disk-unknown" | "staged-tool" | "manual-registration" | "disk-insufficient" | "target-not-empty" | "target-indirect" | "volume-changed" | "environment-mismatch" | "source-changed" | "existing-environment" | "occupancy-unknown" | "resource-busy")[];
            } | undefined;
            preview?: {
                observedAt: number;
                previewedAt: number | null;
                expiresAt: number;
                previewDigest: string | null;
                steps: import("@dsh-mobile/protocol").SetupPreviewStep[];
                risks: ("creates-directories" | "network-access" | "login-may-be-required" | "private-index-manual" | "rosetta-runtime" | "shared-registry" | "disk-unknown" | "staged-tool" | "manual-registration" | "disk-insufficient" | "target-not-empty" | "target-indirect" | "volume-changed" | "environment-mismatch" | "source-changed" | "existing-environment" | "occupancy-unknown" | "resource-busy")[];
                disk: "unknown" | "sufficient" | "insufficient";
                executor: "enabled" | "disabled";
                acknowledgements: ("creates-directories" | "network-access" | "login-may-be-required" | "private-index-manual" | "rosetta-runtime" | "shared-registry" | "disk-unknown" | "staged-tool" | "manual-registration" | "disk-insufficient" | "target-not-empty" | "target-indirect" | "volume-changed" | "environment-mismatch" | "source-changed" | "existing-environment" | "occupancy-unknown" | "resource-busy")[];
                blocking: ("creates-directories" | "network-access" | "login-may-be-required" | "private-index-manual" | "rosetta-runtime" | "shared-registry" | "disk-unknown" | "staged-tool" | "manual-registration" | "disk-insufficient" | "target-not-empty" | "target-indirect" | "volume-changed" | "environment-mismatch" | "source-changed" | "existing-environment" | "occupancy-unknown" | "resource-busy")[];
            } | undefined;
            environmentRevision: number;
            request: SetupRequest;
            recipeDigest: string;
            recipe: SetupRecipePlan;
            evidence?: {
                evidenceId: string;
                sealedAt: number;
                expiresAt: number;
            } | undefined;
            runId: string;
            instanceId: string;
            hostId: string;
            state: "expired" | "failed" | "awaiting-preview" | "previewed" | "blocked" | "approved" | "cancel-requested" | "superseded" | "abandoned" | "running" | "paused" | "waiting-login" | "waiting-manual" | "needs-verification" | "succeeded" | "rolling-back" | "rolled-back" | "cancelled" | "revoked";
            createdAt: number;
            updatedAt: number;
            revision: string;
            contact: string;
            lastContactAt: number | null;
            offlineMs: number | null;
            occupied: boolean;
            sealed: boolean;
        }[];
    };
    /** Recipes the catalog derives for the saved configuration, so the console never offers one that prepare rejects. */
    private available;
    private view;
    plan(actor: HostActor, input: Requests['plan'], now: number, generation: string): {
        nextCursor?: string | undefined;
        items: import("@dsh-mobile/protocol").EnvironmentSetupSigned[];
    };
    report(actor: HostActor, input: Requests['report'], now: number): {
        result: any;
        contact: {
            generation: string;
            commit: () => void;
        } | undefined;
    };
}
