import { isBotId, isBotNodeId, parseBotSigned } from "./bot.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const PLATFORM_APP_CONNECTIONS_PATH = '/api/v1/app/connections';
export const PLATFORM_GITHUB_CONNECT_CALLBACK_PATH = '/api/v1/connectors/github/callback';
export const PLATFORM_BOT_NODE_CONNECTIONS_PATH = '/api/v1/bot-nodes/connections/search';
export const CONNECTION_RESOURCE_LIMIT = 250;
export const CONNECTION_GRANT_RESOURCE_LIMIT = 50;
export const CONNECTION_GRANT_LIMIT = 64;
export const CONNECTION_BOT_LIMIT = 250;
export const CONNECTION_SEARCH_LIMIT = 10;
const literal = (value) => (v) => v === value;
const label = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 256 && !/[\p{Cc}\p{Cs}]/u.test(v);
const revision = (v) => typeof v === 'number' && platformInteger(v) && v > 0;
function exact(value, fields) {
    return platformExact(value, fields);
}
const id = (prefix) => (v) => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const connectionId = id('conn_');
const attemptId = id('cat_');
const connectorId = literal('github');
const isResourceId = (v) => typeof v === 'string' && /^[1-9][0-9]{0,19}:[1-9][0-9]{0,19}$/.test(v);
const list = (guard, limit) => (v) => Array.isArray(v) && v.length <= limit && v.every(guard);
const resourceIds = (v) => list(isResourceId, CONNECTION_GRANT_RESOURCE_LIMIT)(v) && new Set(v).size === v.length;
const botFields = { nodeId: isBotNodeId, botId: isBotId };
const grantFields = { ...botFields, resourceIds };
const isBot = (v) => exact(v, { ...botFields, displayName: label });
const isGrant = (v) => exact(v, grantFields) && v.resourceIds.length > 0;
const isState = (v) => v === 'connected' || v === 'reauthorize';
const isAttemptState = (v) => v === 'pending' || v === 'connected' || v === 'failed' || v === 'expired';
const isConnection = (v) => exact(v, {
    connectionId, connectorId, label, revision, state: isState, grants: list(isGrant, CONNECTION_GRANT_LIMIT),
});
const resource = (v) => exact(v, { id: isResourceId, label });
function githubUrl(v, path) {
    if (typeof v !== 'string' || v.length > 2048 || /[\p{Cc}\p{Cs}\\]/u.test(v))
        return false;
    try {
        const url = new URL(v);
        return url.origin === 'https://github.com' && !url.username && !url.password && !url.hash && url.href === v && path(url.pathname);
    }
    catch {
        return false;
    }
}
export function isGitHubAppInstallationUrl(value) {
    return typeof value === 'string' && value.trim() === value
        && /^https:\/\/github\.com\/apps\/[a-z0-9][a-z0-9-]{0,99}\/installations\/new$/u.test(value);
}
function action(v) { return typeof v === 'object' && v !== null && 'action' in v ? v.action : undefined; }
export function parseAppConnectionRequest(v) {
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
export function parseAppConnectionResponse(v) {
    switch (action(v)) {
        case 'list': return exact(v, { action: literal('list'), enabledConnectors: list(connectorId, 1),
            connections: list(isConnection, 1), bots: list(isBot, CONNECTION_BOT_LIMIT) }) ? v : null;
        case 'start': return exact(v, { action: literal('start'), attemptId, expiresAt: revision,
            authorizationUrl: (value) => githubUrl(value, path => path === '/login/oauth/authorize') }) ? v : null;
        case 'installation': return exact(v, { action: literal('installation'),
            installationUrl: (value) => value === null || isGitHubAppInstallationUrl(value) }) ? v : null;
        case 'status': return exact(v, { action: literal('status'), state: isAttemptState,
            connectionId: (value) => value === null || connectionId(value) })
            && (v.state === 'connected') === (v.connectionId !== null) ? v : null;
        case 'resources': return exact(v, { action: literal('resources'), connectionId, revision,
            resources: list(resource, CONNECTION_RESOURCE_LIMIT) }) ? v : null;
        case 'grant': return exact(v, { action: literal('grant'), connection: isConnection }) ? v : null;
        case 'disconnect': return exact(v, { action: literal('disconnect'), connectionId }) ? v : null;
        default: return null;
    }
}
export const isConnectionSearchQuery = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v);
export function parseBotConnectionSearchRequest(v) {
    return exact(v, {
        query: isConnectionSearchQuery,
        lease: (value) => parseBotSigned(value)?.purpose === 'bot-lease',
    }) ? v : null;
}
export function parseBotConnectionSearchResponse(v) {
    return exact(v, { items: list((value) => exact(value, {
            title: label, url: (url) => githubUrl(url, path => /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(issues|pull)\/[1-9][0-9]*$/.test(path)),
            excerpt: (excerpt) => typeof excerpt === 'string' && excerpt.length <= 1_000 && !/[\p{Cc}\p{Cs}]/u.test(excerpt),
        }), CONNECTION_SEARCH_LIMIT) }) ? v : null;
}
