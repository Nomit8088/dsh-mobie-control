import { type BotKnowledgeCatalogItem, type BotKnowledgeRpcArgsMap } from "@dsh-mobile/protocol";
import type { KnowledgeBinding } from "./knowledge-scope.ts";
import type { BotKnowledgeServiceOptions, KnowledgeNodeConfig, KnowledgeObsidianLibraryConfig } from "./knowledge-service.ts";
export type KnowledgeCatalogScope = Pick<KnowledgeBinding, "platformId" | "nodeId" | "accountId" | "botId">;
type Account = Omit<KnowledgeCatalogScope, "botId">;
type GitConfig = KnowledgeObsidianLibraryConfig & {
    readonly token?: string;
};
/** Owner metadata only. Registration grants no space access and never starts a clone or OAuth flow. */
export declare class KnowledgeCatalog {
    #private;
    constructor(options: Pick<BotKnowledgeServiceOptions, "db" | "key" | "legacy"> & {
        config: KnowledgeNodeConfig;
    });
    hasGitTarget(scope: Account, remoteUrl: string): boolean;
    list(scope: KnowledgeCatalogScope): BotKnowledgeCatalogItem[];
    get(scope: KnowledgeCatalogScope, libraryId: string): BotKnowledgeCatalogItem | undefined;
    git(scope: KnowledgeCatalogScope, libraryId: string): GitConfig | undefined;
    register(scope: KnowledgeCatalogScope, input: BotKnowledgeRpcArgsMap["bot/knowledge/register"]): Promise<BotKnowledgeCatalogItem>;
    settings(scope: KnowledgeCatalogScope, input: BotKnowledgeRpcArgsMap["bot/knowledge/settings"]): BotKnowledgeCatalogItem;
    disconnect(scope: KnowledgeCatalogScope, libraryId: string): void;
    defaultSpace(scope: KnowledgeCatalogScope): string | undefined;
    setDefault(scope: KnowledgeCatalogScope, id: string | null): void;
    purge(botId: string | null, accountId: string): void;
}
export {};
