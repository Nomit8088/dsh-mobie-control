import { BOT_SKILL_MAX_LIST_ITEMS, BotError, resolveSkillDependencies, } from "@dsh-mobile/protocol";
import { isSkillAuthorizedForScope, parseSkillMarkdown } from "./skills.js";
const platform = process.platform === "win32" ? "windows" : process.platform;
const hostPath = /(?:^|[\s`'"(=<>])(?:[a-z]:[\\/]|\\\\|\/(?!\/)|~\/)|file:\/\/|^\s*#!/im;
export function botManifestAllowed(manifest) {
    return manifest.modelInvocable && manifest.executors.includes("bot") && manifest.platforms.some(p => p === platform)
        && !manifest.files.some(file => file.path.startsWith("scripts/"))
        && !hostPath.test(`${manifest.name}\n${manifest.description}`);
}
export function projectBotSkill({ manifest, body }) {
    if (!botManifestAllowed(manifest) || hostPath.test(body))
        throw new BotError("skill/invalid");
    const parsed = parseSkillMarkdown(body, { fallbackSlug: manifest.slug });
    if (parsed.slug !== manifest.slug || parsed.requiredConnectors.some(id => !manifest.requiredConnectors.includes(id))) {
        throw new BotError("skill/invalid");
    }
    return parsed.body;
}
export function botSkillAuthority(admission, target) {
    if (target.targetKind !== "node" || target.targetId !== admission.nodeId ||
        admission.managedSkillSpace(target.accountId, target.botId)?.spaceId !== target.spaceId)
        return;
    const access = admission.checkAccountBotAccess(target.botId, target.accountId);
    if (!access.allowed)
        return;
    const grant = access.policy.grants.find(g => g.accountId === target.accountId && g.botId === target.botId);
    if (grant?.status === "enabled")
        return { grantEpoch: grant.grantEpoch, policyRevision: access.policy.policyRevision };
}
export class BotManagedSkills {
    admission;
    store;
    installed;
    removed;
    /** `removed` lists completed removals of this node. Their names stay reserved so a same-name public skill never takes over. */
    constructor(admission, store, installed, removed = () => []) {
        this.admission = admission;
        this.store = store;
        this.installed = installed;
        this.removed = removed;
    }
    evaluate(ctx, proposed) {
        const space = this.admission.managedSkillSpace(ctx.accountId, ctx.botId);
        if (ctx.publicOnly || !space || space.spaceId !== ctx.managedSkillSpaceId || !ctx.managedAccess?.() ||
            (proposed && proposed.spaceId !== space.spaceId))
            throw new BotError("permission/denied");
        const choices = this.store.managedChoices(space);
        const groups = new Map();
        for (const item of this.installed()) {
            const { delivery, manifest } = item;
            const { target, skillId } = delivery;
            if (target.targetKind !== "node" || target.accountId !== ctx.accountId || target.botId !== ctx.botId || target.spaceId !== space.spaceId)
                continue;
            const authority = botSkillAuthority(this.admission, target);
            if (authority?.grantEpoch !== delivery.grantEpoch || authority.policyRevision !== delivery.policyRevision)
                continue;
            const group = groups.get(manifest.slug) ?? [];
            groups.set(manifest.slug, group);
            try {
                group.push({ skillId, manifest, personal: item.ownerKind === "personal", content: projectBotSkill(item) });
            }
            catch { /* A non-declarative entry cannot participate in a dependency chain. */ }
        }
        const selected = new Map();
        for (const [slug, group] of groups) {
            const choice = choices.get(slug);
            const change = proposed && group.find(item => item.skillId === proposed.skillId);
            const personal = group.filter(item => item.personal);
            const preferred = personal.length ? personal : group;
            const current = choice ? group.find(item => item.skillId === choice.skillId) : preferred.length === 1 ? preferred[0] : undefined;
            if (change && proposed) {
                if (proposed.expectedRevision !== (choice?.revision ?? 0))
                    throw new BotError("skill/conflict");
                if (!proposed.enabled && change !== current)
                    throw new BotError("permission/denied");
                if (proposed.enabled)
                    selected.set(slug, change);
            }
            else if (current && choice?.enabled !== false)
                selected.set(slug, current);
        }
        const entries = [...selected.values()];
        const summaries = [];
        const active = new Map();
        for (const [slug, group] of groups)
            for (const item of group) {
                const { skillId, manifest: m } = item;
                const enabled = selected.get(slug) === item;
                let unavailableReason;
                const closure = enabled && (platform === "linux" || platform === "darwin" || platform === "windows")
                    ? resolveSkillDependencies(skillId, entries, { executor: "bot", platform, invocation: "model" }) : null;
                if (!enabled)
                    unavailableReason = selected.has(slug) || (!choices.has(slug) && group.length > 1) ? "conflict" : "disabled";
                else if (!closure)
                    unavailableReason = "dependency";
                else if (closure.resources.some(id => !space.resources.includes(id)))
                    unavailableReason = "resource";
                else if (!isSkillAuthorizedForScope(closure.requiredConnectors, ctx) || closure.requiredConnectors.some(id => !ctx.managedConnector?.(id)))
                    unavailableReason = "connector";
                if (!unavailableReason)
                    active.set(slug, item);
                summaries.push({ skillId, slug, spaceId: space.spaceId, name: m.name, description: m.description, version: m.version,
                    enabled, available: !unavailableReason, revision: choices.get(slug)?.revision ?? 0,
                    requiredConnectors: closure?.requiredConnectors ?? m.requiredConnectors, resources: closure?.resources ?? m.resources,
                    requiresSkills: m.requiresSkills, ...(unavailableReason ? { unavailableReason } : {}) });
            }
        if (summaries.length > BOT_SKILL_MAX_LIST_ITEMS)
            throw new BotError("skill/invalid");
        const retired = this.removed().flatMap(({ target, slug }) => target.targetKind === "node" && target.accountId === ctx.accountId
            && target.botId === ctx.botId && target.spaceId === space.spaceId && slug ? [slug] : []);
        return { summaries, active, space, reserved: new Set([...choices.keys(), ...groups.keys(), ...retired]) };
    }
    list(ctx) {
        return this.evaluate(ctx).summaries;
    }
    set(ctx, args) {
        const { summaries, space } = this.evaluate(ctx, args);
        const skill = summaries.find(item => item.skillId === args.skillId);
        if (!skill)
            throw new BotError("skill/not-found");
        if (args.enabled && !skill.available)
            throw new BotError("permission/denied");
        this.store.setManagedChoice(space, skill);
        return { ...skill, revision: skill.revision + 1 };
    }
    catalog(ctx) {
        const { active, reserved } = this.evaluate(ctx);
        return { active, reserved };
    }
}
