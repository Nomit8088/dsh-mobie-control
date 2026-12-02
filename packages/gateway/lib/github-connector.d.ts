export interface GitHubConnectorConfig {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly redirectUri: string;
}
export interface GitHubConnectorOptions {
    readonly fetch?: typeof fetch;
    readonly now?: () => number;
    readonly timeoutMs?: number;
}
export interface GitHubUserTokens {
    readonly accessToken: string;
    readonly expiresAt: number;
    readonly refreshToken: string;
    readonly refreshExpiresAt: number;
}
export interface GitHubUser {
    readonly id: string;
    readonly login: string;
}
export interface GitHubRepository {
    readonly installationId: string;
    readonly id: string;
    readonly fullName: string;
    readonly private: boolean;
}
export interface GitHubRepositoryItem {
    readonly title: string;
    readonly url: string;
    readonly excerpt: string;
}
export type GitHubConnectorErrorCode = "invalid-input" | "invalid-response" | "unauthorized" | "forbidden" | "not-found" | "rate-limited" | "unavailable" | "timeout" | "limit-exceeded";
export declare class GitHubConnectorError extends Error {
    readonly code: GitHubConnectorErrorCode;
    readonly status: number | undefined;
    constructor(code: GitHubConnectorErrorCode, status?: number);
}
export declare class GitHubConnector {
    #private;
    constructor(config: GitHubConnectorConfig, options?: GitHubConnectorOptions);
    authorizeUrl(input: {
        state: string;
        codeChallenge: string;
    }): URL;
    exchangeCode(input: {
        code: string;
        codeVerifier: string;
    }): Promise<GitHubUserTokens>;
    /** GitHub consumes the refresh token on success. The caller must serialize and persist the new pair atomically. */
    refreshToken(refreshToken: string): Promise<GitHubUserTokens>;
    getUser(accessToken: string): Promise<GitHubUser>;
    listRepositories(accessToken: string): Promise<readonly GitHubRepository[]>;
    /** Literal matching over at most 150 recently updated Issues and PRs in the authorized repository. */
    listRepositoryItems(accessToken: string, repository: GitHubRepository, query: string, limit: number): Promise<readonly GitHubRepositoryItem[]>;
}
