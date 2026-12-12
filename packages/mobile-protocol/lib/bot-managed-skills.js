import { BOT_SKILL_MAX_LIST_ITEMS, isBotSkillDescription, isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from "./bot-skills.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { isSkillResourceId, isSkillResourceName, isSkillVersion } from "./skill-resources.js";
export const BOT_CAP_MANAGED_SKILLS = "bot/v1/managed-skills";
/**
 * Optional view of skills a Bot may later start on a computer. Only connections that negotiated it receive such rows.
 * They have no switch and never run: dispatch belongs to the task scheduler, which stays closed.
 */
export const BOT_CAP_MANAGED_SKILLS_DISPATCH = "bot/v1/managed-skills-dispatch";
const reasons = ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"];
const missingKinds = ["connector", "dsh-host", "not-installed", "unknown"];
const skillId = (v) => isSkillResourceId(v, "skill");
const switchFields = {
    skillId,
    spaceId: (v) => isSkillResourceId(v, "space"),
    enabled: (v) => typeof v === "boolean",
};
const unique = (check) => (v) => Array.isArray(v) && v.every(check) && new Set(v).size === v.length;
const hostName = (v) => typeof v === "string" && v.trim() === v && v.length >= 1 && v.length <= 80 && !/\p{Cc}/u.test(v);
const host = (v) => platformExact(v, { hostId: (x) => typeof x === "string" && /^h_[0-9a-f]{32}$/.test(x),
    name: hostName, installed: (x) => typeof x === "boolean" });
function isSummary(v) {
    if (!v || typeof v !== "object")
        return false;
    const item = v;
    const base = {
        ...switchFields, slug: isBotSkillSlug, name: isBotSkillName, description: isBotSkillDescription,
        version: isSkillVersion, revision: platformInteger, requiredConnectors: isBotSkillRequiredConnectors,
        requiresSkills: unique(skillId), resources: unique(isSkillResourceName), available: (x) => typeof x === "boolean",
    };
    if (Object.hasOwn(v, "mode")) {
        return platformExact(v, { ...base, mode: (x) => x === "dispatch",
            missing: unique(x => missingKinds.some(k => k === x)), missingConnectors: isBotSkillRequiredConnectors,
            hosts: (x) => Array.isArray(x) && x.length <= 64 && x.every(host) && new Set(x.map(h => h.hostId)).size === x.length,
        }) && !item.enabled && item.available === (item.missing?.length === 0);
    }
    return platformExact(v, {
        ...base,
        ...(Object.hasOwn(v, "unavailableReason") ? { unavailableReason: (x) => reasons.some(r => r === x) } : {}),
    }) && (!item.available || (item.enabled && !Object.hasOwn(v, "unavailableReason")));
}
export function parseBotManagedSkillListArgs(value) {
    return platformParseData(value, v => platformExact(v, {}));
}
export function parseBotManagedSkillSetArgs(value) {
    return platformParseData(value, v => platformExact(v, { ...switchFields, expectedRevision: platformInteger }));
}
export function parseBotManagedSkillListResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        skills: list => Array.isArray(list) && list.length <= BOT_SKILL_MAX_LIST_ITEMS && list.every(isSummary)
            && new Set(list.map(s => s.skillId)).size === list.length && new Set(list.map(s => s.spaceId)).size <= 1,
    }));
}
export function parseBotManagedSkillSetResponse(value) {
    return platformParseData(value, v => platformExact(v, { skill: isSummary }));
}
