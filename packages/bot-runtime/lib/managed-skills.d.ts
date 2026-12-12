import { type BotManagedSkillSetArgs, type BotManagedSkillSummary, type SkillManifest, type SkillTarget } from "@dsh-mobile/protocol";
import type { ManagedSkill, RemovedSkill } from "@dsh-mobile/protocol/skill-consumer";
import type { BotAdmissionController } from "./admission.ts";
import type { BotSkillStore } from "./skill-store.ts";
import { type BotSkillPermissionContext } from "./skills.ts";
export declare function botManifestAllowed(manifest: SkillManifest): boolean;
export declare function projectBotSkill({ manifest, body }: ManagedSkill): string;
export declare function botSkillAuthority(admission: BotAdmissionController, target: SkillTarget): {
    grantEpoch: number;
    policyRevision: number;
} | undefined;
interface Projection {
    skillId: string;
    manifest: SkillManifest;
    personal: boolean;
    content: string;
}
export declare class BotManagedSkills {
    private readonly admission;
    private readonly store;
    private readonly installed;
    private readonly removed;
    /** `removed` lists completed removals of this node. Their names stay reserved so a same-name public skill never takes over. */
    constructor(admission: BotAdmissionController, store: BotSkillStore, installed: () => readonly ManagedSkill[], removed?: () => readonly RemovedSkill[]);
    private evaluate;
    list(ctx: BotSkillPermissionContext): BotManagedSkillSummary[];
    set(ctx: BotSkillPermissionContext, args: BotManagedSkillSetArgs): {
        revision: number;
        skillId: string;
        spaceId: string;
        slug: string;
        name: string;
        description: string;
        version: string;
        requiresSkills: readonly string[];
        requiredConnectors: readonly string[];
        resources: readonly string[];
        enabled: boolean;
        available: boolean;
        unavailableReason?: "conflict" | "model" | "disabled" | "unavailable" | "space" | "connector" | "dependency" | "resource";
    };
    catalog(ctx: BotSkillPermissionContext): {
        active: Map<string, Projection>;
        reserved: Set<string>;
    };
}
export {};
