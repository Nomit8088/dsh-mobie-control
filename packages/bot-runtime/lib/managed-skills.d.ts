import { type BotManagedSkillHost, type BotManagedSkillMissing, type BotManagedSkillSetArgs, type BotManagedSkillSummary, type SkillInventoryItem, type SkillManifest, type SkillTarget } from "@dsh-mobile/protocol";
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
/** Last inventory answer. `unknown` keeps the last known items: an old Gateway or an outage never hides what was known. */
export interface BotSkillInventory {
    readonly state: "ok" | "unknown";
    readonly items: readonly SkillInventoryItem[];
}
/** Node-channel `inventory` cache. Any failure, including 404/400 from an older Gateway, only marks it `unknown`. */
export declare class BotSkillInventoryCache {
    #private;
    private readonly targetId;
    private readonly request;
    constructor(targetId: string, request: (body: {
        targetId: string;
    }) => Promise<unknown>);
    current(): BotSkillInventory;
    refresh(): Promise<void>;
}
/** DSH computers assigned to a Bot, as named in the account policy. Empty while the Bot's DSH dispatch is off. */
export interface BotManagedSkillDispatchHost {
    readonly hostId: string;
    readonly displayName: string;
    readonly displayAlias: string | null;
}
export interface BotManagedSkillDispatchSource {
    inventory(): BotSkillInventory;
    hosts(accountId: string, botId: string): readonly BotManagedSkillDispatchHost[];
}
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
    private readonly dispatch?;
    /** `removed` lists completed removals of this node. Their names stay reserved so a same-name public skill never takes over. */
    constructor(admission: BotAdmissionController, store: BotSkillStore, installed: () => readonly ManagedSkill[], removed?: () => readonly RemovedSkill[], dispatch?: BotManagedSkillDispatchSource | undefined);
    /**
     * Status rows for skills this Bot may start on a computer. Only for connections that negotiated the dispatch view.
     * They carry no switch, never join the prompt catalog and attach no tool.
     */
    private dispatchRows;
    private withDispatch;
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
        unavailableReason?: "conflict" | "space" | "unavailable" | "disabled" | "connector" | "dependency" | "resource" | "model";
        mode?: "dispatch";
        missing?: readonly BotManagedSkillMissing[];
        missingConnectors?: readonly string[];
        hosts?: readonly BotManagedSkillHost[];
    };
    catalog(ctx: BotSkillPermissionContext): {
        active: Map<string, Projection>;
        reserved: Set<string>;
    };
}
export {};
