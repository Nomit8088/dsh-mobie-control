/** Read-only declarative Markdown Skill contracts (`/bot/v1/skills`). Pure portable TS. */
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
export const BOT_CAP_SKILLS = "bot/v1/skills";
export const BOT_SKILL_SOURCES = ["public", "manual", "obsidian"];
export const BOT_SKILL_PRIVATE_SOURCES = ["manual", "obsidian"];
export const BOT_SKILL_MAX_SLUG = 64;
export const BOT_SKILL_MAX_NAME = 120;
export const BOT_SKILL_MAX_DESCRIPTION = 320;
export const BOT_SKILL_MAX_CONTENT_BYTES = 16 * 1024;
export const BOT_SKILL_MAX_TAGS = 12;
export const BOT_SKILL_MAX_TAG_LEN = 32;
export const BOT_SKILL_MAX_CONNECTORS = 12;
export const BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT = 64;
export const BOT_SKILL_MAX_LIST_ITEMS = 256;
export const BOT_SKILL_SLUG_RE = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CONNECTOR_ID_RE = /^[a-z][a-z0-9_:-]{0,63}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;
const BODY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u;
function isPlainRecord(value) {
    if (!value || typeof value !== "object")
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
const isBool = (v) => typeof v === "boolean";
const isPositiveInt = (v) => platformInteger(v) && v > 0;
export function isBotSkillSource(value) {
    return value === "public" || value === "manual" || value === "obsidian";
}
export function isBotSkillSlug(value) {
    return typeof value === "string" && value.length <= BOT_SKILL_MAX_SLUG && BOT_SKILL_SLUG_RE.test(value);
}
export function isBotSkillName(value) {
    if (typeof value !== "string")
        return false;
    const trimmed = value.trim();
    return trimmed.length > 0 && [...trimmed].length <= BOT_SKILL_MAX_NAME && !SINGLE_LINE_CONTROL_RE.test(value);
}
export function isBotSkillDescription(value) {
    return (typeof value === "string" &&
        [...value].length <= BOT_SKILL_MAX_DESCRIPTION &&
        !SINGLE_LINE_CONTROL_RE.test(value));
}
/** First 320 characters of a longer skill description, for Bot frames and the prompt catalog. */
export function botSkillDescriptionPreview(value) {
    const chars = [...value];
    return chars.length <= BOT_SKILL_MAX_DESCRIPTION ? value : chars.slice(0, BOT_SKILL_MAX_DESCRIPTION).join("");
}
export function isBotSkillContent(value) {
    if (typeof value !== "string" || value.trim().length === 0)
        return false;
    if (BODY_CONTROL_RE.test(value))
        return false;
    return utf8(value).length <= BOT_SKILL_MAX_CONTENT_BYTES;
}
export function isBotSkillTags(value) {
    if (!Array.isArray(value) || value.length > BOT_SKILL_MAX_TAGS)
        return false;
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const tag = Object.getOwnPropertyDescriptor(value, i)?.value;
        if (typeof tag !== "string" ||
            tag.length === 0 ||
            tag.length > BOT_SKILL_MAX_TAG_LEN ||
            tag.trim() !== tag ||
            SINGLE_LINE_CONTROL_RE.test(tag) ||
            seen.has(tag)) {
            return false;
        }
        seen.add(tag);
    }
    return true;
}
export function isBotSkillRequiredConnectors(value) {
    if (!Array.isArray(value) || value.length > BOT_SKILL_MAX_CONNECTORS)
        return false;
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const item = Object.getOwnPropertyDescriptor(value, i)?.value;
        if (typeof item !== "string" || !CONNECTOR_ID_RE.test(item) || seen.has(item))
            return false;
        seen.add(item);
    }
    return true;
}
export function isBotSkillsContext(value) {
    return platformExact(value, {
        enabled: v => v === true,
        maxPrivateSkills: v => isPositiveInt(v) && v <= 512,
        publicCount: v => platformInteger(v) && v <= 1_024,
        privateCount: v => platformInteger(v) && v <= 512,
    });
}
function skillSummaryFields(value) {
    return {
        skillId: v => typeof v === "string" && ID_RE.test(v),
        slug: isBotSkillSlug,
        source: isBotSkillSource,
        name: isBotSkillName,
        description: isBotSkillDescription,
        tags: isBotSkillTags,
        requiredConnectors: isBotSkillRequiredConnectors,
        ...(Object.hasOwn(value, "version")
            ? { version: (v) => typeof v === "string" && VERSION_RE.test(v) }
            : {}),
        editable: isBool,
        ...(Object.hasOwn(value, "overriddenByPrivate") ? { overriddenByPrivate: isBool } : {}),
        disabledForBot: isBool,
        revision: isPositiveInt,
        updatedAt: platformInteger,
    };
}
export function isBotSkillSummary(value) {
    if (!isPlainRecord(value))
        return false;
    return platformExact(value, skillSummaryFields(value));
}
export function isBotSkillDetail(value) {
    if (!isPlainRecord(value))
        return false;
    return platformExact(value, {
        ...skillSummaryFields(value),
        content: isBotSkillContent,
    });
}
export function parseBotSkillListArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            ...(Object.hasOwn(v, "includePublic") ? { includePublic: isBool } : {}),
        });
    });
}
export function parseBotSkillGetArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            slug: isBotSkillSlug,
            ...(Object.hasOwn(v, "source") ? { source: isBotSkillSource } : {}),
        });
    });
}
export function parseBotSkillUpsertArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            ...(Object.hasOwn(v, "slug") ? { slug: isBotSkillSlug } : {}),
            ...(Object.hasOwn(v, "name") ? { name: isBotSkillName } : {}),
            ...(Object.hasOwn(v, "description") ? { description: isBotSkillDescription } : {}),
            ...(Object.hasOwn(v, "tags") ? { tags: isBotSkillTags } : {}),
            ...(Object.hasOwn(v, "requiredConnectors")
                ? { requiredConnectors: isBotSkillRequiredConnectors }
                : {}),
            ...(Object.hasOwn(v, "version")
                ? { version: (x) => typeof x === "string" && VERSION_RE.test(x) }
                : {}),
            content: isBotSkillContent,
            ...(Object.hasOwn(v, "expectedRevision") ? { expectedRevision: isPositiveInt } : {}),
        });
    });
}
export function parseBotSkillDeleteArgs(value) {
    return platformParseData(value, v => platformExact(v, { slug: isBotSkillSlug }));
}
export function parseBotSkillListResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        skills: list => Array.isArray(list) &&
            list.length <= BOT_SKILL_MAX_LIST_ITEMS &&
            list.every(isBotSkillSummary),
        maxPrivateSkills: isPositiveInt,
    }));
}
export function parseBotSkillGetResponse(value) {
    return platformParseData(value, v => platformExact(v, { skill: isBotSkillDetail }));
}
export function parseBotSkillUpsertResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        skill: isBotSkillDetail,
        created: isBool,
    }));
}
export function parseBotSkillDeleteResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        slug: isBotSkillSlug,
        deleted: isBool,
    }));
}
