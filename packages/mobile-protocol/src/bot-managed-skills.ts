import { BOT_SKILL_MAX_LIST_ITEMS, isBotSkillDescription, isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from "./bot-skills.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { isSkillResourceId, isSkillResourceName, isSkillVersion } from "./skill-resources.ts";

export const BOT_CAP_MANAGED_SKILLS = "bot/v1/managed-skills" as const;
const reasons = ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"] as const;

export interface BotManagedSkillSummary {
  readonly skillId: string;
  readonly spaceId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly requiresSkills: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly resources: readonly string[];
  readonly enabled: boolean;
  readonly revision: number;
  readonly available: boolean;
  readonly unavailableReason?: (typeof reasons)[number];
}

export type BotManagedSkillListArgs = Record<string, never>;
export interface BotManagedSkillListResponse { readonly skills: readonly BotManagedSkillSummary[] }
export interface BotManagedSkillSetArgs {
  readonly skillId: string;
  readonly spaceId: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
}
export interface BotManagedSkillSetResponse { readonly skill: BotManagedSkillSummary }

const skillId = (v: unknown) => isSkillResourceId(v, "skill");
const switchFields = {
  skillId,
  spaceId: (v: unknown) => isSkillResourceId(v, "space"),
  enabled: (v: unknown) => typeof v === "boolean",
};
const unique = (check: (v: unknown) => boolean) => (v: unknown) =>
  Array.isArray(v) && v.every(check) && new Set(v).size === v.length;

function isSummary(v: unknown): v is BotManagedSkillSummary {
  if (!v || typeof v !== "object") return false;
  const item = v as BotManagedSkillSummary;
  return platformExact(v, {
    ...switchFields, slug: isBotSkillSlug, name: isBotSkillName, description: isBotSkillDescription,
    version: isSkillVersion, revision: platformInteger, requiredConnectors: isBotSkillRequiredConnectors,
    requiresSkills: unique(skillId), resources: unique(isSkillResourceName), available: x => typeof x === "boolean",
    ...(Object.hasOwn(v, "unavailableReason") ? { unavailableReason: (x: unknown) => reasons.some(r => r === x) } : {}),
  }) && (!item.available || (item.enabled && !Object.hasOwn(v, "unavailableReason")));
}

export function parseBotManagedSkillListArgs(value: unknown): BotManagedSkillListArgs | null {
  return platformParseData<BotManagedSkillListArgs>(value, v => platformExact(v, {}));
}

export function parseBotManagedSkillSetArgs(value: unknown): BotManagedSkillSetArgs | null {
  return platformParseData<BotManagedSkillSetArgs>(value, v => platformExact(v, { ...switchFields, expectedRevision: platformInteger }));
}

export function parseBotManagedSkillListResponse(value: unknown): BotManagedSkillListResponse | null {
  return platformParseData<BotManagedSkillListResponse>(value, v => platformExact(v, {
    skills: list => Array.isArray(list) && list.length <= BOT_SKILL_MAX_LIST_ITEMS && list.every(isSummary)
      && new Set(list.map(s => s.skillId)).size === list.length && new Set(list.map(s => s.spaceId)).size <= 1,
  }));
}

export function parseBotManagedSkillSetResponse(value: unknown): BotManagedSkillSetResponse | null {
  return platformParseData<BotManagedSkillSetResponse>(value, v => platformExact(v, { skill: isSummary }));
}
