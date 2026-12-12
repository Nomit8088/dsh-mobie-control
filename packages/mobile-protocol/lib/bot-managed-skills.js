import { BOT_SKILL_MAX_LIST_ITEMS, isBotSkillDescription, isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from "./bot-skills.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { isSkillResourceId, isSkillResourceName, isSkillVersion } from "./skill-resources.js";
export const BOT_CAP_MANAGED_SKILLS = "bot/v1/managed-skills";
const reasons = ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"];
const skillId = (v) => isSkillResourceId(v, "skill");
const switchFields = {
    skillId,
    spaceId: (v) => isSkillResourceId(v, "space"),
    enabled: (v) => typeof v === "boolean",
};
const unique = (check) => (v) => Array.isArray(v) && v.every(check) && new Set(v).size === v.length;
function isSummary(v) {
    if (!v || typeof v !== "object")
        return false;
    const item = v;
    return platformExact(v, {
        ...switchFields, slug: isBotSkillSlug, name: isBotSkillName, description: isBotSkillDescription,
        version: isSkillVersion, revision: platformInteger, requiredConnectors: isBotSkillRequiredConnectors,
        requiresSkills: unique(skillId), resources: unique(isSkillResourceName), available: x => typeof x === "boolean",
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
