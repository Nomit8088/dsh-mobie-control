import { isBotId, isBotNodeId, parseBotSigned } from './bot.ts';
import { isPlatformBase64url, platformExact, platformInteger } from './platform.ts';
import type { BotSigned } from './bot.ts';

export const PLATFORM_APP_CONNECTIONS_PATH = '/api/v1/app/connections' as const;
export const PLATFORM_GITHUB_CONNECT_CALLBACK_PATH = '/api/v1/connectors/github/callback' as const;
export const PLATFORM_BOT_NODE_CONNECTIONS_PATH = '/api/v1/bot-nodes/connections/search' as const;
export const CONNECTION_RESOURCE_LIMIT = 250;
export const CONNECTION_GRANT_RESOURCE_LIMIT = 50;
export const CONNECTION_GRANT_LIMIT = 64;
export const CONNECTION_BOT_LIMIT = 250;
export const CONNECTION_SEARCH_LIMIT = 10;

export type ConnectorId = 'github';
export interface ConnectionBot { readonly nodeId: string; readonly botId: string }
export interface AppConnectionBot extends ConnectionBot { readonly displayName: string }
export interface AppConnectionResource { readonly id: string; readonly label: string }
export interface AppConnectionGrant extends ConnectionBot { readonly resourceIds: readonly string[] }
export interface AppConnection {
  readonly connectionId: string;
  readonly connectorId: ConnectorId;
  readonly label: string;
  readonly revision: number;
  readonly state: 'connected' | 'reauthorize';
  readonly grants: readonly AppConnectionGrant[];
}

export type AppConnectionRequest =
  | { readonly action: 'list' }
  | { readonly action: 'start'; readonly connectorId: ConnectorId }
  | { readonly action: 'installation'; readonly connectorId: ConnectorId }
  | { readonly action: 'status'; readonly attemptId: string }
  | { readonly action: 'resources'; readonly connectionId: string }
  | ({ readonly action: 'grant'; readonly connectionId: string; readonly revision: number } & AppConnectionGrant)
  | { readonly action: 'disconnect'; readonly connectionId: string; readonly revision: number };

export type AppConnectionResponse =
  | { readonly action: 'list'; readonly enabledConnectors: readonly ConnectorId[]; readonly connections: readonly AppConnection[]; readonly bots: readonly AppConnectionBot[] }
  | { readonly action: 'start'; readonly attemptId: string; readonly authorizationUrl: string; readonly expiresAt: number }
  | { readonly action: 'installation'; readonly installationUrl: string | null }
  | { readonly action: 'status'; readonly state: 'pending' | 'connected' | 'failed' | 'expired'; readonly connectionId: string | null }
  | { readonly action: 'resources'; readonly connectionId: string; readonly revision: number; readonly resources: readonly AppConnectionResource[] }
  | { readonly action: 'grant'; readonly connection: AppConnection }
  | { readonly action: 'disconnect'; readonly connectionId: string };

export interface BotConnectionSearchRequest {
  readonly lease: BotSigned<'bot-lease'>;
  readonly query: string;
}

export interface BotConnectionSearchItem {
  readonly title: string;
  readonly url: string;
  readonly excerpt: string;
}

export interface BotConnectionSearchResponse { readonly items: readonly BotConnectionSearchItem[] }

const literal = <T extends string>(value: T) => (v: unknown): v is T => v === value;
const label = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 256 && !/[\p{Cc}\p{Cs}]/u.test(v);
const revision = (v: unknown): v is number => typeof v === 'number' && platformInteger(v) && v > 0;

function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}
const id = (prefix: string) => (v: unknown): v is string => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const connectionId = id('conn_');
const attemptId = id('cat_');
const connectorId = literal('github');
const isResourceId = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,19}:[1-9][0-9]{0,19}$/.test(v);
const list = <T>(guard: (value: unknown) => value is T, limit: number) => (v: unknown): v is readonly T[] =>
  Array.isArray(v) && v.length <= limit && v.every(guard);
const resourceIds = (v: unknown): v is readonly string[] => list(isResourceId, CONNECTION_GRANT_RESOURCE_LIMIT)(v) && new Set(v).size === v.length;
const botFields = { nodeId: isBotNodeId, botId: isBotId };
const grantFields = { ...botFields, resourceIds };
const isBot = (v: unknown): v is AppConnectionBot => exact(v, { ...botFields, displayName: label });
const isGrant = (v: unknown): v is AppConnectionGrant => exact(v, grantFields) && v.resourceIds.length > 0;
const isState = (v: unknown): v is AppConnection['state'] => v === 'connected' || v === 'reauthorize';
const isAttemptState = (v: unknown): v is Extract<AppConnectionResponse, { action: 'status' }>['state'] =>
  v === 'pending' || v === 'connected' || v === 'failed' || v === 'expired';
const isConnection = (v: unknown): v is AppConnection => exact(v, {
  connectionId, connectorId, label, revision, state: isState, grants: list(isGrant, CONNECTION_GRANT_LIMIT),
});
const resource = (v: unknown): v is AppConnectionResource => exact(v, { id: isResourceId, label });

function githubUrl(v: unknown, path: (value: string) => boolean): v is string {
  if (typeof v !== 'string' || v.length > 2048 || /[\p{Cc}\p{Cs}\\]/u.test(v)) return false;
  try {
    const url = new URL(v);
    return url.origin === 'https://github.com' && !url.username && !url.password && !url.hash && url.href === v && path(url.pathname);
  } catch { return false; }
}

export function isGitHubAppInstallationUrl(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value
    && /^https:\/\/github\.com\/apps\/[a-z0-9][a-z0-9-]{0,99}\/installations\/new$/u.test(value);
}

function action(v: unknown): unknown { return typeof v === 'object' && v !== null && 'action' in v ? v.action : undefined; }

export function parseAppConnectionRequest(v: unknown): AppConnectionRequest | null {
  switch (action(v)) {
    case 'list': return exact(v, { action: literal('list') }) ? v : null;
    case 'start': return exact(v, { action: literal('start'), connectorId }) ? v : null;
    case 'installation': return exact(v, { action: literal('installation'), connectorId }) ? v : null;
    case 'status': return exact(v, { action: literal('status'), attemptId }) ? v : null;
    case 'resources': return exact(v, { action: literal('resources'), connectionId }) ? v : null;
    case 'grant': return exact(v, { action: literal('grant'), connectionId, revision, ...grantFields }) ? v : null;
    case 'disconnect': return exact(v, { action: literal('disconnect'), connectionId, revision }) ? v : null;
    default: return null;
  }
}

export function parseAppConnectionResponse(v: unknown): AppConnectionResponse | null {
  switch (action(v)) {
    case 'list': return exact(v, { action: literal('list'), enabledConnectors: list(connectorId, 1),
      connections: list(isConnection, 1), bots: list(isBot, CONNECTION_BOT_LIMIT) }) ? v : null;
    case 'start': return exact(v, { action: literal('start'), attemptId, expiresAt: revision,
      authorizationUrl: (value: unknown): value is string => githubUrl(value, path => path === '/login/oauth/authorize') }) ? v : null;
    case 'installation': return exact(v, { action: literal('installation'),
      installationUrl: (value: unknown): value is string | null => value === null || isGitHubAppInstallationUrl(value) }) ? v : null;
    case 'status': return exact(v, { action: literal('status'), state: isAttemptState,
      connectionId: (value: unknown): value is string | null => value === null || connectionId(value) })
      && (v.state === 'connected') === (v.connectionId !== null) ? v : null;
    case 'resources': return exact(v, { action: literal('resources'), connectionId, revision,
      resources: list(resource, CONNECTION_RESOURCE_LIMIT) }) ? v : null;
    case 'grant': return exact(v, { action: literal('grant'), connection: isConnection }) ? v : null;
    case 'disconnect': return exact(v, { action: literal('disconnect'), connectionId }) ? v : null;
    default: return null;
  }
}

export const isConnectionSearchQuery = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v);

export function parseBotConnectionSearchRequest(v: unknown): BotConnectionSearchRequest | null {
  return exact(v, {
    query: isConnectionSearchQuery,
    lease: (value: unknown): value is BotSigned<'bot-lease'> => parseBotSigned(value)?.purpose === 'bot-lease',
  }) ? v : null;
}

export function parseBotConnectionSearchResponse(v: unknown): BotConnectionSearchResponse | null {
  return exact(v, { items: list((value: unknown): value is BotConnectionSearchItem => exact(value, {
    title: label, url: (url: unknown): url is string => githubUrl(url, path =>
      /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(issues|pull)\/[1-9][0-9]*$/.test(path)),
    excerpt: (excerpt: unknown): excerpt is string => typeof excerpt === 'string' && excerpt.length <= 1_000 && !/[\p{Cc}\p{Cs}]/u.test(excerpt),
  }), CONNECTION_SEARCH_LIMIT) }) ? v : null;
}
