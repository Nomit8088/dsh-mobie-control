import { platformExact } from "./platform.js";
import { actionOf, bool, connectionState, literal, revision } from "./bot-fields.js";
export const BOT_CAP_GITLAB_CONNECTION = "bot/v1/gitlab-connection";
export const BOT_CAP_GITLAB_PROJECT_READ = 'bot/v1/gitlab-project-read';
export const BOT_CAP_CTEAM_CONNECTION = "bot/v1/cteam-connection";
export const BOT_CAP_OBSIDIAN_CONNECTION = "bot/v1/obsidian-connection";
export const BOT_MAX_GITLAB_INSTANCES = 16;
const instanceId = (value) => typeof value === "string" && /^[a-f0-9]{32}$/u.test(value);
const writePolicy = (value) => value === "always_ask" || value === "auto_notes";
const token = (value) => typeof value === "string" && /^[\x21-\x7e]{1,2048}$/u.test(value);
const userId = (value) => typeof value === "string" && /^[A-Za-z0-9_.@-]{1,128}$/u.test(value);
const alias = (value) => typeof value === "string" && value.length >= 1 && value.length <= 80 && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const nullable = (check) => (value) => value === null || check(value);
function url(value) {
    return typeof value === "string" && value.length <= 2048 && /^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/u.test(value)
        && !/[\s\p{Cc}\p{Cf}\p{Cs}\\]/u.test(value);
}
function httpsUrl(value) {
    return url(value) && value.startsWith("https://");
}
export function isBotVaultPath(value) {
    return typeof value === "string" && value.length >= 1 && value.length <= 512
        && !/[\\:%\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
        && value.split("/").every(part => {
            const portable = part.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
            return part.length <= 255 && portable.length > 0 && portable.trim() === portable && !portable.endsWith(".")
                && !/[\\/:*?"<>|%]/u.test(portable) && ![".git", ".obsidian"].includes(portable);
        });
}
function branch(value) {
    return typeof value === "string" && value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value)
        && !value.includes("..") && value.split("/").every(part => part.length && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"));
}
function has(value, key) {
    return typeof value === "object" && value !== null && Object.hasOwn(value, key);
}
export function isBotGitLabProjectScope(value) {
    return platformExact(value, {
        projectId: (id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0,
        path: (path) => typeof path === 'string' && path.length <= 255
            && /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/u.test(path),
        ...(has(value, 'bugLabel') && { bugLabel: (label) => alias(label)
                && !/^(?:any|none)$/iu.test(label) && !/[,，]/u.test(label) }),
    });
}
export function parseBotGitLabConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "list": return platformExact(value, { action: literal(action) }) ? { action } : null;
        case 'get_project_scope': return platformExact(value, { action: literal(action), instanceId }) ? value : null;
        case 'set_project_scope': return platformExact(value, { action: literal(action), instanceId, revision,
            scope: nullable(isBotGitLabProjectScope) }) ? value : null;
        case "view":
        case "test": return platformExact(value, { action: literal(action), instanceId }) ? value : null;
        case "disconnect": return platformExact(value, { action: literal(action), instanceId, revision }) ? value : null;
        case "toggle": return platformExact(value, { action: literal(action), instanceId, revision, botEnabled: bool }) ? value : null;
        case "connect": return platformExact(value, {
            action: literal(action), baseUrl: url, accessToken: token, ...(has(value, "alias") ? { alias } : {}),
        }) ? value : null;
        default: return null;
    }
}
export function parseBotCTeamConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "view":
        case "test": return platformExact(value, { action: literal(action) }) ? value : null;
        case "disconnect": return platformExact(value, { action: literal(action), revision }) ? value : null;
        case "toggle": return platformExact(value, { action: literal(action), revision, botEnabled: bool }) ? value : null;
        case "connect": return platformExact(value, { action: literal(action), accessToken: token, userId }) ? value : null;
        default: return null;
    }
}
export function parseBotObsidianConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "view":
        case "test":
        case "sync": return platformExact(value, { action: literal(action) }) ? value : null;
        case "disconnect": return platformExact(value, { action: literal(action), revision }) ? value : null;
        case "toggle": return platformExact(value, { action: literal(action), revision, botEnabled: bool }) ? value : null;
        case "update_policy": return platformExact(value, { action: literal(action), revision, writePolicy }) ? value : null;
        case "connect": return platformExact(value, {
            action: literal(action), remoteUrl: httpsUrl, accessToken: token, branch,
            ...(has(value, "notesSubdir") ? { notesSubdir: isBotVaultPath } : {}),
            ...(has(value, "skillsSubdir") ? { skillsSubdir: isBotVaultPath } : {}),
            ...(has(value, "writePolicy") ? { writePolicy } : {}),
        }) ? value : null;
        default: return null;
    }
}
const viewFields = { botEnabled: bool, revision, state: connectionState };
const gitlabView = (value) => platformExact(value, { ...viewFields, instanceId, baseUrl: url, alias: nullable(alias) });
const cteamView = (value) => platformExact(value, { ...viewFields, userId });
const obsidianView = (value) => platformExact(value, {
    ...viewFields, remoteUrl: httpsUrl, branch, notesSubdir: nullable(isBotVaultPath),
    skillsSubdir: nullable(isBotVaultPath), writePolicy,
});
const syncStatus = (value) => value === "synced" || value === "unchanged" || value === "conflict";
export function parseBotGitLabConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case 'get_project_scope':
        case 'set_project_scope': return platformExact(value, { action: literal(action), instanceId, revision,
            scope: nullable(isBotGitLabProjectScope) }) ? value : null;
        case "list": return platformExact(value, {
            action: literal(action),
            connections: (items) => Array.isArray(items)
                && items.length <= BOT_MAX_GITLAB_INSTANCES && items.every(gitlabView)
                && new Set(items.map(item => item.instanceId)).size === items.length,
        }) ? value : null;
        case "view":
        case "test":
        case "connect":
        case "toggle":
        case "disconnect": return platformExact(value, { action: literal(action), connection: nullable(gitlabView) }) ? value : null;
        default: return null;
    }
}
export function parseBotCTeamConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "view":
        case "test":
        case "connect":
        case "toggle":
        case "disconnect": return platformExact(value, { action: literal(action), connection: nullable(cteamView) }) ? value : null;
        default: return null;
    }
}
export function parseBotObsidianConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "sync": return platformExact(value, { action: literal(action), connection: nullable(obsidianView), status: syncStatus }) ? value : null;
        case "view":
        case "test":
        case "connect":
        case "toggle":
        case "disconnect":
        case "update_policy": return platformExact(value, { action: literal(action), connection: nullable(obsidianView) }) ? value : null;
        default: return null;
    }
}
