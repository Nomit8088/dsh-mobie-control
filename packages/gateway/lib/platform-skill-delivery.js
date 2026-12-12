import { isBotSkillContent, isSkillInventoryResponse, parseSkillRequest, platformCanonicalJson as json, SKILL_MAX_INVENTORY_ITEMS, } from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from "./platform-common.js";
import { sqliteAll } from "./platform-control-helpers.js";
import { skillProjection } from "./platform-skill-access.js";
import { PlatformSkills } from "./platform-skills.js";
/** Bot plain-text rule for `SKILL.md`, applied before any byte reaches a node and before a skill may gain the bot executor. */
export function isBotSkillBody(body) {
    return isBotSkillContent(body) && !/^\s*#!|<\s*script\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|on(?:load|error|click)\s*=/im.test(body);
}
export class PlatformSkillDelivery extends PlatformSkills {
    page(endpoint, subject, request, now) {
        const { targetId, sinceRevision, limit = 20 } = request;
        requirePlatform(targetId === endpoint.id, 'permission/denied');
        if (request.inspectDeliveryId) {
            const change = this.lookup(endpoint, now, request.inspectDeliveryId);
            const { state, ownerKind } = change;
            // A failed or unknown update still proves the skill is authorized here. Downloads stay limited to pending
            // work and to re-acquiring a current applied release.
            const { signed, release } = this.issue(subject, change, now);
            // A removal has no artifact, so no release evidence accompanies it. Releases are matched by ID.
            return { signedChanges: [signed], releases: release ? [release] : [], inspection: { state: state === 'removed' ? 'removed' : state, ownerKind },
                nextRevision: sinceRevision, resetRequired: false, hasMore: false };
        }
        // Library: a computer that missed a publication or joined late gets every live personal skill of its owner now.
        if (endpoint.kind === 'host')
            this.syncLibraryHost(targetId, now);
        const cursor = this.store.db.prepare(`SELECT coalesce(max(revision),0) AS latest,max(revision=? AND i.delivery_id IS NOT NULL) AS known
      FROM platform_skill_deliveries LEFT JOIN platform_skill_installs i USING(delivery_id) WHERE target_kind=? AND target_id=?`).get(sinceRevision, endpoint.kind, targetId);
        // Cursor 0 means the endpoint holds no local install evidence, e.g. a new or replaced root or lost state.
        // Current applied installs are then offered again, so the target converges without a new release.
        // Removed, failed and unknown deliveries are never re-offered.
        const wanted = sinceRevision === 0 ? ['pending', 'deferred', 'applied'] : ['pending', 'deferred'];
        const scopes = sqliteAll(this.store, `SELECT DISTINCT d.scope FROM platform_skill_deliveries d
      JOIN platform_skill_installs i USING(delivery_id) WHERE d.target_kind=? AND d.target_id=? AND i.state IN (${wanted.map(() => '?').join(',')})`, endpoint.kind, targetId, ...wanted);
        const changes = scopes.flatMap(({ scope }) => {
            const target = JSON.parse(scope);
            if (!endpoint.allows(target))
                return [];
            try {
                return this.current(target, 0, now).filter(change => wanted.includes(change.state) && (change.state !== 'applied' || change.payload.action !== 'remove'));
            }
            catch (error) {
                // A revoked account on a shared node must not block other accounts' plans.
                if (error instanceof PlatformHttpError && error.code === 'permission/denied')
                    return [];
                throw error;
            }
        }).sort((a, b) => a.payload.desiredRevision - b.payload.desiredRevision);
        // An older pending delivery can become eligible again when its dependency is restored.
        const issued = this.store.db.prepare(`SELECT 1 FROM platform_skill_operations WHERE subject=? AND method='permit'
      AND operation_id=? AND parameter_digest=?`);
        const resetRequired = sinceRevision > 0 && (!cursor?.known || changes.some(({ payload, selection }) => payload.desiredRevision <= sinceRevision && !issued.get(subject, payload.deliveryId, selection)));
        const pending = resetRequired ? changes : changes.filter(change => change.payload.desiredRevision > sinceRevision);
        const page = pending.slice(0, limit).map(change => this.issue(subject, change, now));
        const hasMore = pending.length > limit;
        return { signedChanges: page.map(entry => entry.signed), releases: page.flatMap(entry => entry.release ? [entry.release] : []), resetRequired, hasMore,
            nextRevision: hasMore ? page[page.length - 1].signed.payload.desiredRevision : Number(cursor?.latest) };
    }
    lookup(endpoint, now, deliveryId, revision = null) {
        const row = this.store.db.prepare(`SELECT scope FROM platform_skill_deliveries WHERE target_kind=? AND target_id=?
      AND (delivery_id=? OR revision=?)`).get(endpoint.kind, endpoint.id, deliveryId, revision);
        requirePlatform(row, 'permission/denied');
        const target = JSON.parse(String(row.scope));
        requirePlatform(endpoint.allows(target), 'permission/denied');
        const current = this.current(target, 0, now).find(({ payload }) => payload.deliveryId === deliveryId || payload.desiredRevision === revision);
        requirePlatform(current, 'permission/denied');
        return current;
    }
    /**
     * Library: DSH-only personal skills that recorded this node's Bots, each with the owner's eligible computers and whether
     * they installed it. Status only, no artifact or permit. A Bot target whose delivery authority lapsed is left out.
     */
    inventory(endpoint, request, now) {
        requirePlatform(endpoint.kind === 'node' && request.targetId === endpoint.id, 'permission/denied');
        const rows = sqliteAll(this.store, `SELECT s.*,NULL AS role,NULL AS allow_fork,c.manifest,r.version
      FROM platform_skills s JOIN platform_skill_releases r ON r.skill_id=s.skill_id AND r.release_id=s.current_release_id
      JOIN platform_skill_candidates c ON c.skill_id=r.skill_id AND c.candidate_id=r.candidate_id
      WHERE s.owner_kind='personal' AND s.retired_revision IS NULL
        AND EXISTS (SELECT 1 FROM json_each(s.targets) WHERE json_extract(value,'$.targetKind')='node' AND json_extract(value,'$.targetId')=?)
      ORDER BY s.slug,s.skill_id`, endpoint.id);
        const installed = this.store.db.prepare(`SELECT 1 FROM platform_skill_installs i JOIN platform_skill_deliveries d USING(delivery_id,skill_id)
      WHERE i.skill_id=? AND d.scope=? AND d.action<>'remove' AND (i.state='applied' OR i.applied_release_id IS NOT NULL)`);
        const items = [];
        for (const row of rows) {
            const manifest = JSON.parse(row.manifest);
            if (json(manifest.executors) !== json(['dsh']))
                continue;
            const bots = JSON.parse(row.targets).filter((target) => target.targetKind === 'node' && target.targetId === endpoint.id && target.accountId === row.owner_id && endpoint.allows(target)
                && this.bindings([target], now, true)[0] !== null);
            if (!bots.length)
                continue;
            const hosts = this.libraryTargets(row, now).filter(target => target.targetKind === 'host' && this.bindings([target], now, true)[0] !== null)
                .map(target => ({ hostId: target.targetId, installed: !!installed.get(row.skill_id, json(target)) }));
            const item = { skillId: row.skill_id, accountId: row.owner_id, slug: row.slug, name: manifest.name,
                description: manifest.description, version: row.version, requiredConnectors: manifest.requiredConnectors,
                bots: bots.map(({ botId, spaceId }) => ({ botId, spaceId })).slice(0, 64), hosts: hosts.slice(0, 64) };
            // Never return a row the node would reject, e.g. a name outside the Bot skill rules.
            if (isSkillInventoryResponse({ items: [item] }))
                items.push(item);
            if (items.length >= SKILL_MAX_INVENTORY_ITEMS)
                break;
        }
        return { items };
    }
    async pull(actor, method, data, reauthenticate) {
        const channel = 'hostId' in actor ? 'host' : 'node';
        const subject = json(actor);
        const transact = (run) => this.store.transaction(now => {
            reauthenticate();
            return run(skillProjection(this.store, actor, now), now);
        });
        if (method === 'plan') {
            const request = parseSkillRequest(channel, method, data);
            requirePlatform(request);
            return transact((endpoint, now) => this.page(endpoint, subject, request, now));
        }
        if (method === 'inventory') {
            requirePlatform(this.library, 'resource/not-found');
            const request = parseSkillRequest(channel, method, data);
            requirePlatform(request);
            return transact((endpoint, now) => this.inventory(endpoint, request, now));
        }
        if (method === 'status') {
            const request = parseSkillRequest(channel, method, data);
            requirePlatform(request?.method === 'report');
            return transact((endpoint, now) => {
                const previous = this.operation(subject, 'report', request.operationId);
                if (!previous)
                    return { state: 'unknown' };
                const { revision } = JSON.parse(previous.receipt);
                const current = this.lookup(endpoint, now, null, revision);
                requirePlatform(current.payload.skillId === previous.skill_id, 'permission/denied');
                return { state: 'succeeded', receipt: { method: 'report', operationId: request.operationId,
                        parameterDigest: previous.parameter_digest, result: { revision } } };
            });
        }
        if (method === 'report') {
            const request = parseSkillRequest(channel, method, data);
            requirePlatform(request);
            return transact((endpoint, now) => {
                const change = this.lookup(endpoint, now, request.deliveryId);
                const { revision } = this.recordReport(subject, request, change, now);
                return { revision };
            });
        }
        const request = parseSkillRequest(channel, method, data);
        requirePlatform(method === 'download' && request);
        const { deliveryId, releaseId, offset, length } = request;
        const authorize = (endpoint, now) => {
            const change = this.lookup(endpoint, now, deliveryId);
            const { state, payload } = change;
            // An applied delivery may be fetched again by its own target after local state was lost. Same release, same permit.
            requirePlatform((state === 'pending' || state === 'deferred' || state === 'applied') && payload.action !== 'remove'
                && payload.releaseId === releaseId, 'permission/denied');
            this.checkPermit(subject, change, now);
            requirePlatform(offset < payload.bytes);
            return { manifest_digest: payload.manifestDigest, bundle_digest: payload.bundleDigest, tree_digest: payload.treeDigest, bytes: payload.bytes };
        };
        const file = await this.files.inspect(transact(authorize));
        if (channel === 'node') {
            const { contents, manifest } = JSON.parse(file.data.toString('utf8'));
            const body = Buffer.from(contents[manifest.files.findIndex((file) => file.path === 'SKILL.md')], 'base64url').toString('utf8');
            requirePlatform(isBotSkillBody(body), 'permission/denied');
        }
        return transact((endpoint, now) => {
            authorize(endpoint, now);
            file.recheck();
            return { bytes: file.data.subarray(offset, offset + length).toString('base64url'), eof: offset + length >= file.data.length };
        });
    }
}
