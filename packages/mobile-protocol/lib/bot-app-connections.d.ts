export declare const BOT_CAP_GITLAB_CONNECTION: "bot/v1/gitlab-connection";
export declare const BOT_CAP_GITLAB_PROJECT_READ: "bot/v1/gitlab-project-read";
export declare const BOT_CAP_CTEAM_CONNECTION: "bot/v1/cteam-connection";
export declare const BOT_CAP_OBSIDIAN_CONNECTION: "bot/v1/obsidian-connection";
export declare const BOT_MAX_GITLAB_INSTANCES = 16;
export type BotObsidianWritePolicy = "always_ask" | "auto_notes";
interface ConnectionView {
    readonly revision: number;
    readonly botEnabled: boolean;
    readonly state: "connected" | "reauthorize";
}
export interface BotGitLabConnection extends ConnectionView {
    readonly instanceId: string;
    readonly baseUrl: string;
    readonly alias: string | null;
}
export interface BotCTeamConnection extends ConnectionView {
    readonly userId: string;
}
export interface BotObsidianConnection extends ConnectionView {
    readonly remoteUrl: string;
    readonly branch: string;
    readonly notesSubdir: string | null;
    readonly skillsSubdir: string | null;
    readonly writePolicy: BotObsidianWritePolicy;
}
type Toggle = {
    readonly action: "toggle";
    readonly botEnabled: boolean;
    readonly revision: number;
};
type Disconnect = {
    readonly action: "disconnect";
    readonly revision: number;
};
type SingletonLookup = {
    readonly action: "view" | "test";
};
export interface BotGitLabProjectScope {
    readonly projectId: number;
    readonly path: string;
    readonly bugLabel?: string;
}
export type BotGitLabConnectionRequest = {
    readonly action: 'get_project_scope';
    readonly instanceId: string;
} | {
    readonly action: 'set_project_scope';
    readonly instanceId: string;
    readonly revision: number;
    readonly scope: BotGitLabProjectScope | null;
} | {
    readonly action: "list";
} | ({
    readonly instanceId: string;
} & (SingletonLookup | Toggle | Disconnect)) | {
    readonly action: "connect";
    readonly baseUrl: string;
    readonly accessToken: string;
    readonly alias?: string;
};
export type BotCTeamConnectionRequest = SingletonLookup | Toggle | Disconnect | {
    readonly action: "connect";
    readonly accessToken: string;
    readonly userId: string;
};
export type BotObsidianConnectionRequest = SingletonLookup | Toggle | Disconnect | {
    readonly action: "sync";
} | {
    readonly action: "update_policy";
    readonly writePolicy: BotObsidianWritePolicy;
    readonly revision: number;
} | {
    readonly action: "connect";
    readonly remoteUrl: string;
    readonly accessToken: string;
    readonly branch: string;
    readonly notesSubdir?: string;
    readonly skillsSubdir?: string;
    readonly writePolicy?: BotObsidianWritePolicy;
};
type ViewResponse<A, T> = {
    readonly action: A;
    readonly connection: T | null;
};
export type BotGitLabConnectionResponse = ViewResponse<Exclude<BotGitLabConnectionRequest["action"], "list" | 'get_project_scope' | 'set_project_scope'>, BotGitLabConnection> | {
    readonly action: 'get_project_scope' | 'set_project_scope';
    readonly instanceId: string;
    readonly revision: number;
    readonly scope: BotGitLabProjectScope | null;
} | {
    readonly action: "list";
    readonly connections: readonly BotGitLabConnection[];
};
export type BotCTeamConnectionResponse = ViewResponse<BotCTeamConnectionRequest["action"], BotCTeamConnection>;
export type BotObsidianConnectionResponse = ViewResponse<Exclude<BotObsidianConnectionRequest["action"], "sync">, BotObsidianConnection> | (ViewResponse<"sync", BotObsidianConnection> & {
    readonly status: "synced" | "unchanged" | "conflict";
});
export declare function isBotVaultPath(value: unknown): value is string;
export declare function isBotGitLabProjectScope(value: unknown): value is BotGitLabProjectScope;
export declare function parseBotGitLabConnectionRequest(value: unknown): BotGitLabConnectionRequest | null;
export declare function parseBotCTeamConnectionRequest(value: unknown): BotCTeamConnectionRequest | null;
export declare function parseBotObsidianConnectionRequest(value: unknown): BotObsidianConnectionRequest | null;
export declare function parseBotGitLabConnectionResponse(value: unknown): BotGitLabConnectionResponse | null;
export declare function parseBotCTeamConnectionResponse(value: unknown): BotCTeamConnectionResponse | null;
export declare function parseBotObsidianConnectionResponse(value: unknown): BotObsidianConnectionResponse | null;
export {};
