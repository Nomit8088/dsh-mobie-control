/** Read-only declarative Markdown Skill contracts (`/bot/v1/skills`). Pure portable TS. */
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";

export const BOT_CAP_SKILLS = "bot/v1/skills" as const;

export const BOT_SKILL_SOURCES = ["public", "manual", "obsidian"] as const;
export type BotSkillSource = (typeof BOT_SKILL_SOURCES)[number];

export const BOT_SKILL_PRIVATE_SOURCES = ["manual", "obsidian"] as const;
export type BotPrivateSkillSource = (typeof BOT_SKILL_PRIVATE_SOURCES)[number];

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

export interface BotSkillsContext {
  readonly enabled: true;
  readonly maxPrivateSkills: number;
  readonly publicCount: number;
  readonly privateCount: number;
}

export interface BotSkillSummary {
  readonly skillId: string;
  readonly slug: string;
  readonly source: BotSkillSource;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly version?: string;
  readonly editable: boolean;
  readonly overriddenByPrivate?: boolean;
  readonly disabledForBot: boolean;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface BotSkillDetail extends BotSkillSummary {
  readonly content: string;
}

export interface BotSkillListArgs {
  readonly includePublic?: boolean;
}

export interface BotSkillListResponse {
  readonly skills: readonly BotSkillSummary[];
  readonly maxPrivateSkills: number;
}

export interface BotSkillGetArgs {
  readonly slug: string;
  readonly source?: BotSkillSource;
}

export interface BotSkillGetResponse {
  readonly skill: BotSkillDetail;
}

export interface BotSkillUpsertArgs {
  readonly slug?: string;
  readonly name?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly requiredConnectors?: readonly string[];
  readonly version?: string;
  readonly content: string;
  readonly expectedRevision?: number;
}

export interface BotSkillUpsertResponse {
  readonly skill: BotSkillDetail;
  readonly created: boolean;
}

export interface BotSkillDeleteArgs {
  readonly slug: string;
}

export interface BotSkillDeleteResponse {
  readonly slug: string;
  readonly deleted: boolean;
}

const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CONNECTOR_ID_RE = /^[a-z][a-z0-9_:-]{0,63}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;
const BODY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isPositiveInt = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;

export function isBotSkillSource(value: unknown): value is BotSkillSource {
  return value === "public" || value === "manual" || value === "obsidian";
}

export function isBotSkillSlug(value: unknown): value is string {
  return typeof value === "string" && value.length <= BOT_SKILL_MAX_SLUG && BOT_SKILL_SLUG_RE.test(value);
}

export function isBotSkillName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && [...trimmed].length <= BOT_SKILL_MAX_NAME && !SINGLE_LINE_CONTROL_RE.test(value);
}

export function isBotSkillDescription(value: unknown): value is string {
  return (
    typeof value === "string" &&
    [...value].length <= BOT_SKILL_MAX_DESCRIPTION &&
    !SINGLE_LINE_CONTROL_RE.test(value)
  );
}

/** First 320 characters of a longer skill description, for Bot frames and the prompt catalog. */
export function botSkillDescriptionPreview(value: string): string {
  const chars = [...value];
  return chars.length <= BOT_SKILL_MAX_DESCRIPTION ? value : chars.slice(0, BOT_SKILL_MAX_DESCRIPTION).join("");
}

export function isBotSkillContent(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  if (BODY_CONTROL_RE.test(value)) return false;
  return utf8(value).length <= BOT_SKILL_MAX_CONTENT_BYTES;
}

export function isBotSkillTags(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > BOT_SKILL_MAX_TAGS) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const tag: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
    if (
      typeof tag !== "string" ||
      tag.length === 0 ||
      tag.length > BOT_SKILL_MAX_TAG_LEN ||
      tag.trim() !== tag ||
      SINGLE_LINE_CONTROL_RE.test(tag) ||
      seen.has(tag)
    ) {
      return false;
    }
    seen.add(tag);
  }
  return true;
}

export function isBotSkillRequiredConnectors(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > BOT_SKILL_MAX_CONNECTORS) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
    if (typeof item !== "string" || !CONNECTOR_ID_RE.test(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

export function isBotSkillsContext(value: unknown): value is BotSkillsContext {
  return platformExact(value, {
    enabled: v => v === true,
    maxPrivateSkills: v => isPositiveInt(v) && (v as number) <= 512,
    publicCount: v => platformInteger(v) && (v as number) <= 1_024,
    privateCount: v => platformInteger(v) && (v as number) <= 512,
  });
}

function skillSummaryFields(value: Record<string, unknown>): Record<string, (v: unknown) => boolean> {
  return {
    skillId: v => typeof v === "string" && ID_RE.test(v),
    slug: isBotSkillSlug,
    source: isBotSkillSource,
    name: isBotSkillName,
    description: isBotSkillDescription,
    tags: isBotSkillTags,
    requiredConnectors: isBotSkillRequiredConnectors,
    ...(Object.hasOwn(value, "version")
      ? { version: (v: unknown) => typeof v === "string" && VERSION_RE.test(v) }
      : {}),
    editable: isBool,
    ...(Object.hasOwn(value, "overriddenByPrivate") ? { overriddenByPrivate: isBool } : {}),
    disabledForBot: isBool,
    revision: isPositiveInt,
    updatedAt: platformInteger,
  };
}

export function isBotSkillSummary(value: unknown): value is BotSkillSummary {
  if (!isPlainRecord(value)) return false;
  return platformExact(value, skillSummaryFields(value));
}

export function isBotSkillDetail(value: unknown): value is BotSkillDetail {
  if (!isPlainRecord(value)) return false;
  return platformExact(value, {
    ...skillSummaryFields(value),
    content: isBotSkillContent,
  });
}

export function parseBotSkillListArgs(value: unknown): BotSkillListArgs | null {
  return platformParseData<BotSkillListArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      ...(Object.hasOwn(v, "includePublic") ? { includePublic: isBool } : {}),
    });
  });
}

export function parseBotSkillGetArgs(value: unknown): BotSkillGetArgs | null {
  return platformParseData<BotSkillGetArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      slug: isBotSkillSlug,
      ...(Object.hasOwn(v, "source") ? { source: isBotSkillSource } : {}),
    });
  });
}

export function parseBotSkillUpsertArgs(value: unknown): BotSkillUpsertArgs | null {
  return platformParseData<BotSkillUpsertArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      ...(Object.hasOwn(v, "slug") ? { slug: isBotSkillSlug } : {}),
      ...(Object.hasOwn(v, "name") ? { name: isBotSkillName } : {}),
      ...(Object.hasOwn(v, "description") ? { description: isBotSkillDescription } : {}),
      ...(Object.hasOwn(v, "tags") ? { tags: isBotSkillTags } : {}),
      ...(Object.hasOwn(v, "requiredConnectors")
        ? { requiredConnectors: isBotSkillRequiredConnectors }
        : {}),
      ...(Object.hasOwn(v, "version")
        ? { version: (x: unknown) => typeof x === "string" && VERSION_RE.test(x) }
        : {}),
      content: isBotSkillContent,
      ...(Object.hasOwn(v, "expectedRevision") ? { expectedRevision: isPositiveInt } : {}),
    });
  });
}

export function parseBotSkillDeleteArgs(value: unknown): BotSkillDeleteArgs | null {
  return platformParseData<BotSkillDeleteArgs>(value, v =>
    platformExact(v, { slug: isBotSkillSlug }),
  );
}

export function parseBotSkillListResponse(value: unknown): BotSkillListResponse | null {
  return platformParseData<BotSkillListResponse>(value, v =>
    platformExact(v, {
      skills: list =>
        Array.isArray(list) &&
        list.length <= BOT_SKILL_MAX_LIST_ITEMS &&
        list.every(isBotSkillSummary),
      maxPrivateSkills: isPositiveInt,
    }),
  );
}

export function parseBotSkillGetResponse(value: unknown): BotSkillGetResponse | null {
  return platformParseData<BotSkillGetResponse>(value, v =>
    platformExact(v, { skill: isBotSkillDetail }),
  );
}

export function parseBotSkillUpsertResponse(value: unknown): BotSkillUpsertResponse | null {
  return platformParseData<BotSkillUpsertResponse>(value, v =>
    platformExact(v, {
      skill: isBotSkillDetail,
      created: isBool,
    }),
  );
}

export function parseBotSkillDeleteResponse(value: unknown): BotSkillDeleteResponse | null {
  return platformParseData<BotSkillDeleteResponse>(value, v =>
    platformExact(v, {
      slug: isBotSkillSlug,
      deleted: isBool,
    }),
  );
}
