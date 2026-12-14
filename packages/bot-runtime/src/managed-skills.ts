import {
  BOT_SKILL_MAX_LIST_ITEMS, BotError, botSkillDescriptionPreview, isSkillInventoryResponse, resolveSkillDependencies,
  type BotManagedSkillHost, type BotManagedSkillMissing, type BotManagedSkillSetArgs, type BotManagedSkillSummary,
  type SkillInventoryItem, type SkillManifest, type SkillTarget,
} from "@dsh-mobile/protocol";
import type { ManagedSkill, RemovedSkill } from "@dsh-mobile/protocol/skill-consumer";
import type { BotAdmissionController } from "./admission.ts";
import type { BotSkillStore } from "./skill-store.ts";
import { isSkillAuthorizedForScope, parseSkillMarkdown, type BotSkillPermissionContext } from "./skills.ts";

const platform = process.platform === "win32" ? "windows" : process.platform;
const hostPath = /(?:^|[\s`'"(=<>])(?:[a-z]:[\\/]|\\\\|\/(?!\/)|~\/)|file:\/\/|^\s*#!/im;

export function botManifestAllowed(manifest: SkillManifest): boolean {
  return manifest.modelInvocable && manifest.executors.includes("bot") && manifest.platforms.some(p => p === platform)
    && !manifest.files.some(file => file.path.startsWith("scripts/"))
    && !hostPath.test(`${manifest.name}\n${manifest.description}`);
}

export function projectBotSkill({ manifest, body }: ManagedSkill): string {
  if (!botManifestAllowed(manifest) || hostPath.test(body)) throw new BotError("skill/invalid");
  const parsed = parseSkillMarkdown(body, { fallbackSlug: manifest.slug });
  if (parsed.slug !== manifest.slug || parsed.requiredConnectors.some(id => !manifest.requiredConnectors.includes(id))) {
    throw new BotError("skill/invalid");
  }
  return parsed.body;
}

export function botSkillAuthority(admission: BotAdmissionController, target: SkillTarget) {
  if (target.targetKind !== "node" || target.targetId !== admission.nodeId ||
      admission.managedSkillSpace(target.accountId, target.botId)?.spaceId !== target.spaceId) return;
  const access = admission.checkAccountBotAccess(target.botId, target.accountId);
  if (!access.allowed) return;
  const grant = access.policy.grants.find(g => g.accountId === target.accountId && g.botId === target.botId);
  if (grant?.status === "enabled") return { grantEpoch: grant.grantEpoch, policyRevision: access.policy.policyRevision };
}

/** Last inventory answer. `unknown` keeps the last known items: an old Gateway or an outage never hides what was known. */
export interface BotSkillInventory {
  readonly state: "ok" | "unknown";
  readonly items: readonly SkillInventoryItem[];
}

/** Node-channel `inventory` cache. Any failure, including 404/400 from an older Gateway, only marks it `unknown`. */
export class BotSkillInventoryCache {
  #current: BotSkillInventory = { state: "unknown", items: [] };

  constructor(private readonly targetId: string, private readonly request: (body: { targetId: string }) => Promise<unknown>) {}

  current(): BotSkillInventory {
    return this.#current;
  }

  async refresh(): Promise<void> {
    try {
      const body = await this.request({ targetId: this.targetId });
      if (!isSkillInventoryResponse(body)) throw new BotError("authority/unavailable");
      this.#current = { state: "ok", items: body.items };
    } catch {
      this.#current = { state: "unknown", items: this.#current.items };
    }
  }
}

/** DSH computers assigned to a Bot, as named in the account policy. Empty while the Bot's DSH dispatch is off. */
export interface BotManagedSkillDispatchHost { readonly hostId: string; readonly displayName: string; readonly displayAlias: string | null }
export interface BotManagedSkillDispatchSource {
  inventory(): BotSkillInventory;
  hosts(accountId: string, botId: string): readonly BotManagedSkillDispatchHost[];
}

const MAX_DISPATCH_HOSTS = 64;
const dispatchHostId = /^h_[0-9a-f]{32}$/;
function hostName({ hostId, displayName, displayAlias }: BotManagedSkillDispatchHost): string {
  for (const raw of [displayAlias, displayName]) {
    const name = typeof raw === "string" ? [...raw.replace(/\p{Cc}/gu, " ").trim()].slice(0, 80).join("").trimEnd() : "";
    if (name) return name;
  }
  return hostId;
}

interface Projection {
  skillId: string;
  manifest: SkillManifest;
  personal: boolean;
  content: string;
}

export class BotManagedSkills {
  /** `removed` lists completed removals of this node. Their names stay reserved so a same-name public skill never takes over. */
  constructor(
    private readonly admission: BotAdmissionController,
    private readonly store: BotSkillStore,
    private readonly installed: () => readonly ManagedSkill[],
    private readonly removed: () => readonly RemovedSkill[] = () => [],
    private readonly dispatch?: BotManagedSkillDispatchSource,
  ) {}

  /**
   * Status rows for skills this Bot may start on a computer. Only for connections that negotiated the dispatch view.
   * They carry no switch, never join the prompt catalog and attach no tool.
   */
  private dispatchRows(ctx: BotSkillPermissionContext, spaceId: string, taken: ReadonlySet<string>, room: number): BotManagedSkillSummary[] {
    if (!ctx.managedDispatch || !this.dispatch || room <= 0) return [];
    const { state, items } = this.dispatch.inventory();
    const assigned = this.dispatch.hosts(ctx.accountId, ctx.botId).filter(h => dispatchHostId.test(h.hostId)).slice(0, MAX_DISPATCH_HOSTS);
    const rows: BotManagedSkillSummary[] = [];
    for (const item of items) {
      if (rows.length >= room) break;
      if (item.accountId !== ctx.accountId || taken.has(item.skillId)
          || !item.bots.some(bot => bot.botId === ctx.botId && bot.spaceId === spaceId)) continue;
      // `dsh` is the computer itself, covered by `dsh-host`. Credentials on the computer are checked when it runs.
      const missingConnectors = item.requiredConnectors.filter(id => id !== "dsh"
        && (!isSkillAuthorizedForScope([id], ctx) || !ctx.managedConnector?.(id)));
      const hosts: BotManagedSkillHost[] = assigned.map(host => ({ hostId: host.hostId, name: hostName(host),
        installed: item.hosts.some(h => h.hostId === host.hostId && h.installed) }));
      const missing: BotManagedSkillMissing[] = [];
      if (missingConnectors.length) missing.push("connector");
      if (!hosts.length) missing.push("dsh-host");
      if (state === "unknown") missing.push("unknown");
      else if (hosts.length && !hosts.some(host => host.installed)) missing.push("not-installed");
      rows.push({ skillId: item.skillId, slug: item.slug, spaceId, name: item.name, description: botSkillDescriptionPreview(item.description), version: item.version,
        enabled: false, available: missing.length === 0, revision: 0, requiredConnectors: item.requiredConnectors, resources: [],
        requiresSkills: [], mode: "dispatch", missing, missingConnectors, hosts });
    }
    return rows;
  }

  private withDispatch(ctx: BotSkillPermissionContext, summaries: BotManagedSkillSummary[], spaceId: string) {
    return [...summaries, ...this.dispatchRows(ctx, spaceId, new Set(summaries.map(s => s.skillId)), BOT_SKILL_MAX_LIST_ITEMS - summaries.length)];
  }

  private evaluate(ctx: BotSkillPermissionContext, proposed?: BotManagedSkillSetArgs) {
    const space = this.admission.managedSkillSpace(ctx.accountId, ctx.botId);
    if (ctx.publicOnly || !space || space.spaceId !== ctx.managedSkillSpaceId || !ctx.managedAccess?.() ||
        (proposed && proposed.spaceId !== space.spaceId)) throw new BotError("permission/denied");
    const choices = this.store.managedChoices(space);
    const installedNames = new Set<string>();
    const groups = new Map<string, Projection[]>();
    for (const item of this.installed()) {
      const { delivery, manifest } = item;
      const { target, skillId } = delivery;
      if (target.targetKind !== "node" || target.accountId !== ctx.accountId || target.botId !== ctx.botId || target.spaceId !== space.spaceId) continue;
      installedNames.add(manifest.slug);
      const authority = botSkillAuthority(this.admission, target);
      if (authority?.grantEpoch !== delivery.grantEpoch || authority.policyRevision !== delivery.policyRevision) continue;
      const group = groups.get(manifest.slug) ?? [];
      groups.set(manifest.slug, group);
      try {
        group.push({ skillId, manifest, personal: item.ownerKind === "personal", content: projectBotSkill(item) });
      } catch { /* A non-declarative entry cannot participate in a dependency chain. */ }
    }
    const selected = new Map<string, Projection>();
    for (const [slug, group] of groups) {
      const choice = choices.get(slug);
      const change = proposed && group.find(item => item.skillId === proposed.skillId);
      const personal = group.filter(item => item.personal);
      const preferred = personal.length ? personal : group;
      const current = choice ? group.find(item => item.skillId === choice.skillId) : preferred.length === 1 ? preferred[0] : undefined;
      if (change && proposed) {
        if (proposed.expectedRevision !== (choice?.revision ?? 0)) throw new BotError("skill/conflict");
        if (!proposed.enabled && change !== current) throw new BotError("permission/denied");
        if (proposed.enabled) selected.set(slug, change);
      } else if (current && choice?.enabled !== false) selected.set(slug, current);
    }
    const entries = [...selected.values()];
    const summaries: BotManagedSkillSummary[] = [];
    const active = new Map<string, Projection>();
    for (const [slug, group] of groups) for (const item of group) {
      const { skillId, manifest: m } = item;
      const enabled = selected.get(slug) === item;
      let unavailableReason: BotManagedSkillSummary["unavailableReason"];
      const closure = enabled && (platform === "linux" || platform === "darwin" || platform === "windows")
        ? resolveSkillDependencies(skillId, entries, { executor: "bot", platform, invocation: "model" }) : null;
      if (!enabled) unavailableReason = selected.has(slug) || (!choices.has(slug) && group.length > 1) ? "conflict" : "disabled";
      else if (!closure) unavailableReason = "dependency";
      else if (closure.resources.some(id => !space.resources.includes(id))) unavailableReason = "resource";
      else if (!isSkillAuthorizedForScope(closure.requiredConnectors, ctx) || closure.requiredConnectors.some(id => !ctx.managedConnector?.(id))) unavailableReason = "connector";
      if (!unavailableReason) active.set(slug, item);
      summaries.push({ skillId, slug, spaceId: space.spaceId, name: m.name, description: botSkillDescriptionPreview(m.description), version: m.version,
        enabled, available: !unavailableReason, revision: choices.get(slug)?.revision ?? 0,
        requiredConnectors: closure?.requiredConnectors ?? m.requiredConnectors, resources: closure?.resources ?? m.resources,
        requiresSkills: m.requiresSkills, ...(unavailableReason ? { unavailableReason } : {}) });
    }
    if (summaries.length > BOT_SKILL_MAX_LIST_ITEMS) throw new BotError("skill/invalid");
    const retired = this.removed().flatMap(({ target, slug }) => target.targetKind === "node" && target.accountId === ctx.accountId
      && target.botId === ctx.botId && target.spaceId === space.spaceId && slug ? [slug] : []);
    return { summaries, active, space, reserved: new Set([...choices.keys(), ...installedNames, ...retired]) };
  }

  list(ctx: BotSkillPermissionContext) {
    const { summaries, space } = this.evaluate(ctx);
    return this.withDispatch(ctx, summaries, space.spaceId);
  }

  set(ctx: BotSkillPermissionContext, args: BotManagedSkillSetArgs) {
    const { summaries, space } = this.evaluate(ctx, args);
    const skill = summaries.find(item => item.skillId === args.skillId);
    if (!skill) {
      if (this.withDispatch(ctx, summaries, space.spaceId).some(item => item.skillId === args.skillId)) throw new BotError("permission/denied");
      throw new BotError("skill/not-found");
    }
    if (args.enabled && !skill.available) throw new BotError("permission/denied");
    this.store.setManagedChoice(space, skill);
    return { ...skill, revision: skill.revision + 1 };
  }

  catalog(ctx: BotSkillPermissionContext) {
    const { active, reserved } = this.evaluate(ctx);
    return { active, reserved };
  }
}
