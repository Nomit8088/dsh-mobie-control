import { platformExact } from "./platform.ts";
import { actionOf, bool, connectionState, literal, revision } from "./bot-fields.ts";

export const BOT_CAP_GITLAB_CONNECTION = "bot/v1/gitlab-connection" as const;
export const BOT_CAP_GITLAB_PROJECT_READ = 'bot/v1/gitlab-project-read' as const;
export const BOT_CAP_CTEAM_CONNECTION = "bot/v1/cteam-connection" as const;
export const BOT_CAP_OBSIDIAN_CONNECTION = "bot/v1/obsidian-connection" as const;
export const BOT_MAX_GITLAB_INSTANCES = 16;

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

type Toggle = { readonly action: "toggle"; readonly botEnabled: boolean; readonly revision: number };
type Disconnect = { readonly action: "disconnect"; readonly revision: number };
type SingletonLookup = { readonly action: "view" | "test" };

export interface BotGitLabProjectScope {
  readonly projectId: number;
  readonly path: string;
  readonly bugLabel?: string;
}

export type BotGitLabConnectionRequest =
  | { readonly action: 'get_project_scope'; readonly instanceId: string }
  | { readonly action: 'set_project_scope'; readonly instanceId: string; readonly revision: number; readonly scope: BotGitLabProjectScope | null }
  | { readonly action: "list" }
  | ({ readonly instanceId: string } & (SingletonLookup | Toggle | Disconnect))
  | { readonly action: "connect"; readonly baseUrl: string; readonly accessToken: string; readonly alias?: string };

export type BotCTeamConnectionRequest = SingletonLookup | Toggle | Disconnect
  | { readonly action: "connect"; readonly accessToken: string; readonly userId: string };

export type BotObsidianConnectionRequest = SingletonLookup | Toggle | Disconnect
  | { readonly action: "sync" }
  | { readonly action: "update_policy"; readonly writePolicy: BotObsidianWritePolicy; readonly revision: number }
  | { readonly action: "connect"; readonly remoteUrl: string; readonly accessToken: string; readonly branch: string;
      readonly notesSubdir?: string; readonly skillsSubdir?: string; readonly writePolicy?: BotObsidianWritePolicy };

type ViewResponse<A, T> = { readonly action: A; readonly connection: T | null };
export type BotGitLabConnectionResponse = ViewResponse<Exclude<BotGitLabConnectionRequest["action"], "list" | 'get_project_scope' | 'set_project_scope'>, BotGitLabConnection>
  | { readonly action: 'get_project_scope' | 'set_project_scope'; readonly instanceId: string; readonly revision: number; readonly scope: BotGitLabProjectScope | null }
  | { readonly action: "list"; readonly connections: readonly BotGitLabConnection[] };
export type BotCTeamConnectionResponse = ViewResponse<BotCTeamConnectionRequest["action"], BotCTeamConnection>;
export type BotObsidianConnectionResponse = ViewResponse<Exclude<BotObsidianConnectionRequest["action"], "sync">, BotObsidianConnection>
  | (ViewResponse<"sync", BotObsidianConnection> & { readonly status: "synced" | "unchanged" | "conflict" });

const instanceId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/u.test(value);
const writePolicy = (value: unknown): value is BotObsidianWritePolicy => value === "always_ask" || value === "auto_notes";
const token = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,2048}$/u.test(value);
const userId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_.@-]{1,128}$/u.test(value);
const alias = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= 80 && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const nullable = <T>(check: (value: unknown) => value is T) => (value: unknown): value is T | null => value === null || check(value);

function url(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2048 && /^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/u.test(value)
    && !/[\s\p{Cc}\p{Cf}\p{Cs}\\]/u.test(value);
}

function httpsUrl(value: unknown): value is string {
  return url(value) && value.startsWith("https://");
}

export function isBotVaultPath(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 512
    && !/[\\:%\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
    && value.split("/").every(part => {
      const portable = part.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
      return part.length <= 255 && portable.length > 0 && portable.trim() === portable && !portable.endsWith(".")
        && !/[\\/:*?"<>|%]/u.test(portable) && ![".git", ".obsidian"].includes(portable);
    });
}

function branch(value: unknown): value is string {
  return typeof value === "string" && value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value)
    && !value.includes("..") && value.split("/").every(part => part.length && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"));
}

function has(value: unknown, key: string): boolean {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key);
}

export function isBotGitLabProjectScope(value: unknown): value is BotGitLabProjectScope {
  return platformExact(value, {
    projectId: (id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0,
    path: (path): path is string => typeof path === 'string' && path.length <= 255
      && /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/u.test(path),
    ...(has(value, 'bugLabel') && { bugLabel: (label: unknown): label is string => alias(label)
      && !/^(?:any|none)$/iu.test(label) && !/[,，]/u.test(label) }),
  });
}

export function parseBotGitLabConnectionRequest(value: unknown): BotGitLabConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "list": return platformExact(value, { action: literal(action) }) ? { action } : null;
    case 'get_project_scope': return platformExact(value, { action: literal(action), instanceId }) ? value as BotGitLabConnectionRequest : null;
    case 'set_project_scope': return platformExact(value, { action: literal(action), instanceId, revision,
      scope: nullable(isBotGitLabProjectScope) }) ? value as BotGitLabConnectionRequest : null;
    case "view":
    case "test": return platformExact(value, { action: literal(action), instanceId }) ? value as BotGitLabConnectionRequest : null;
    case "disconnect": return platformExact(value, { action: literal(action), instanceId, revision }) ? value as BotGitLabConnectionRequest : null;
    case "toggle": return platformExact(value, { action: literal(action), instanceId, revision, botEnabled: bool }) ? value as BotGitLabConnectionRequest : null;
    case "connect": return platformExact(value, {
      action: literal(action), baseUrl: url, accessToken: token, ...(has(value, "alias") ? { alias } : {}),
    }) ? value as BotGitLabConnectionRequest : null;
    default: return null;
  }
}

export function parseBotCTeamConnectionRequest(value: unknown): BotCTeamConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "view":
    case "test": return platformExact(value, { action: literal(action) }) ? value as BotCTeamConnectionRequest : null;
    case "disconnect": return platformExact(value, { action: literal(action), revision }) ? value as BotCTeamConnectionRequest : null;
    case "toggle": return platformExact(value, { action: literal(action), revision, botEnabled: bool }) ? value as BotCTeamConnectionRequest : null;
    case "connect": return platformExact(value, { action: literal(action), accessToken: token, userId }) ? value as BotCTeamConnectionRequest : null;
    default: return null;
  }
}

export function parseBotObsidianConnectionRequest(value: unknown): BotObsidianConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "view":
    case "test":
    case "sync": return platformExact(value, { action: literal(action) }) ? value as BotObsidianConnectionRequest : null;
    case "disconnect": return platformExact(value, { action: literal(action), revision }) ? value as BotObsidianConnectionRequest : null;
    case "toggle": return platformExact(value, { action: literal(action), revision, botEnabled: bool }) ? value as BotObsidianConnectionRequest : null;
    case "update_policy": return platformExact(value, { action: literal(action), revision, writePolicy }) ? value as BotObsidianConnectionRequest : null;
    case "connect": return platformExact(value, {
      action: literal(action), remoteUrl: httpsUrl, accessToken: token, branch,
      ...(has(value, "notesSubdir") ? { notesSubdir: isBotVaultPath } : {}),
      ...(has(value, "skillsSubdir") ? { skillsSubdir: isBotVaultPath } : {}),
      ...(has(value, "writePolicy") ? { writePolicy } : {}),
    }) ? value as BotObsidianConnectionRequest : null;
    default: return null;
  }
}

const viewFields = { botEnabled: bool, revision, state: connectionState };
const gitlabView = (value: unknown): value is BotGitLabConnection =>
  platformExact(value, { ...viewFields, instanceId, baseUrl: url, alias: nullable(alias) });
const cteamView = (value: unknown): value is BotCTeamConnection =>
  platformExact(value, { ...viewFields, userId });
const obsidianView = (value: unknown): value is BotObsidianConnection => platformExact(value, {
  ...viewFields, remoteUrl: httpsUrl, branch, notesSubdir: nullable(isBotVaultPath),
  skillsSubdir: nullable(isBotVaultPath), writePolicy,
});
const syncStatus = (value: unknown): value is "synced" | "unchanged" | "conflict" =>
  value === "synced" || value === "unchanged" || value === "conflict";

export function parseBotGitLabConnectionResponse(value: unknown): BotGitLabConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case 'get_project_scope':
    case 'set_project_scope': return platformExact(value, { action: literal(action), instanceId, revision,
      scope: nullable(isBotGitLabProjectScope) }) ? value as BotGitLabConnectionResponse : null;
    case "list": return platformExact(value, {
      action: literal(action),
      connections: (items): items is readonly BotGitLabConnection[] => Array.isArray(items)
        && items.length <= BOT_MAX_GITLAB_INSTANCES && items.every(gitlabView)
        && new Set(items.map(item => item.instanceId)).size === items.length,
    }) ? value as BotGitLabConnectionResponse : null;
    case "view":
    case "test":
    case "connect":
    case "toggle":
    case "disconnect": return platformExact(value, { action: literal(action), connection: nullable(gitlabView) }) ? value as BotGitLabConnectionResponse : null;
    default: return null;
  }
}

export function parseBotCTeamConnectionResponse(value: unknown): BotCTeamConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "view":
    case "test":
    case "connect":
    case "toggle":
    case "disconnect": return platformExact(value, { action: literal(action), connection: nullable(cteamView) }) ? value as BotCTeamConnectionResponse : null;
    default: return null;
  }
}

export function parseBotObsidianConnectionResponse(value: unknown): BotObsidianConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "sync": return platformExact(value, { action: literal(action), connection: nullable(obsidianView), status: syncStatus }) ? value as BotObsidianConnectionResponse : null;
    case "view":
    case "test":
    case "connect":
    case "toggle":
    case "disconnect":
    case "update_policy": return platformExact(value, { action: literal(action), connection: nullable(obsidianView) }) ? value as BotObsidianConnectionResponse : null;
    default: return null;
  }
}
