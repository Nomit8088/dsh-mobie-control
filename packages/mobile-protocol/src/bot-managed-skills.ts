import { BOT_SKILL_MAX_LIST_ITEMS, isBotSkillDescription, isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from "./bot-skills.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { isSkillResourceId, isSkillResourceName, isSkillVersion } from "./skill-resources.ts";

export const BOT_CAP_MANAGED_SKILLS = "bot/v1/managed-skills" as const;
/**
 * Optional view of skills a Bot may later start on a computer. Only connections that negotiated it receive such rows.
 * They have no switch and never run: dispatch belongs to the task scheduler, which stays closed.
 */
export const BOT_CAP_MANAGED_SKILLS_DISPATCH = "bot/v1/managed-skills-dispatch" as const;
const reasons = ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"] as const;
const missingKinds = ["connector", "dsh-host", "not-installed", "unknown"] as const;
export type BotManagedSkillMissing = (typeof missingKinds)[number];
export interface BotManagedSkillHost { readonly hostId: string; readonly name: string; readonly installed: boolean }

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
  /** Dispatch rows only: always disabled; `available` means nothing is missing, not that it can run now. */
  readonly mode?: "dispatch";
  readonly missing?: readonly BotManagedSkillMissing[];
  readonly missingConnectors?: readonly string[];
  readonly hosts?: readonly BotManagedSkillHost[];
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

const hostName = (v: unknown) => typeof v === "string" && v.trim() === v && v.length >= 1 && v.length <= 80 && !/\p{Cc}/u.test(v);
const host = (v: unknown) => platformExact(v, { hostId: (x: unknown) => typeof x === "string" && /^h_[0-9a-f]{32}$/.test(x),
  name: hostName, installed: (x: unknown) => typeof x === "boolean" });

function isSummary(v: unknown): v is BotManagedSkillSummary {
  if (!v || typeof v !== "object") return false;
  const item = v as BotManagedSkillSummary;
  const base = {
    ...switchFields, slug: isBotSkillSlug, name: isBotSkillName, description: isBotSkillDescription,
    version: isSkillVersion, revision: platformInteger, requiredConnectors: isBotSkillRequiredConnectors,
    requiresSkills: unique(skillId), resources: unique(isSkillResourceName), available: (x: unknown) => typeof x === "boolean",
  };
  if (Object.hasOwn(v, "mode")) {
    return platformExact(v, { ...base, mode: (x: unknown) => x === "dispatch",
      missing: unique(x => missingKinds.some(k => k === x)), missingConnectors: isBotSkillRequiredConnectors,
      hosts: (x: unknown) => Array.isArray(x) && x.length <= 64 && x.every(host) && new Set(x.map(h => h.hostId)).size === x.length,
    }) && !item.enabled && item.available === (item.missing?.length === 0);
  }
  return platformExact(v, {
    ...base,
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
