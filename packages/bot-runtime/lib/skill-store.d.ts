import type { DatabaseSync } from "node:sqlite";
import { type BotPrivateSkillSource } from "@dsh-mobile/protocol";
import type { BotManagedSpace } from "./config.ts";
export interface ManagedChoice {
    slug: string;
    skillId: string;
    enabled: boolean;
    revision: number;
}
export interface StoredAccountSkill {
    readonly skillId: string;
    readonly accountId: string;
    readonly slug: string;
    readonly source: BotPrivateSkillSource;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly version?: string;
    readonly content: string;
    readonly revision: number;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface AccountSkillUpsertRecord {
    readonly slug: string;
    readonly source: BotPrivateSkillSource;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly version?: string;
    readonly content: string;
    readonly expectedRevision?: number;
}
/**
 * SQLite store for per-account private read-only Skills (`account_skills`),
 * strictly isolated by `accountId`. Includes `source: 'manual' | 'obsidian'`
 * and `syncObsidianSkills` contract reserved for Phase 2 Obsidian Vault sync.
 */
export declare class BotSkillStore {
    #private;
    constructor(db: DatabaseSync);
    private runTransaction;
    managedChoices(space: BotManagedSpace): Map<string, ManagedChoice>;
    setManagedChoice(space: BotManagedSpace, choice: ManagedChoice): void;
    listByAccount(accountId: string): StoredAccountSkill[];
    countByAccount(accountId: string): number;
    getBySlug(accountId: string, slug: string): StoredAccountSkill | null;
    upsert(accountId: string, record: AccountSkillUpsertRecord, maxPerAccount?: number, now?: number): {
        readonly skill: StoredAccountSkill;
        readonly created: boolean;
    };
    deleteBySlug(accountId: string, slug: string): boolean;
    /**
     * Reserved Phase 2 synchronization contract for Obsidian Vault skills (`source = 'obsidian'`).
     * Upserts synced vault skills without overwriting user `manual` skills of the same slug,
     * and removes stale `obsidian` entries no longer present in the vault.
     */
    syncObsidianSkills(accountId: string, incoming: readonly Omit<AccountSkillUpsertRecord, "source">[], maxPerAccount?: number, now?: number): {
        readonly upserted: number;
        readonly removed: number;
        readonly skippedManualConflicts: readonly string[];
    };
    purgeAccountSkills(accountId: string): number;
}
