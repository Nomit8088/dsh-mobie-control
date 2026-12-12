import { randomBytes } from 'node:crypto';
import { parseSkillRequest, platformCanonicalJson as json, skillCanonicalDigest as digest, SKILL_MAX_CHUNK_BYTES, } from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
import { sqliteAll, sqliteGet } from "./platform-control-helpers.js";
import { skillAuthority, resourceSubject } from "./platform-skill-access.js";
import { PlatformSkillDelivery } from "./platform-skill-delivery.js";
import { PlatformSkillReview } from "./platform-skill-review.js";
import { assertSkillText, MAX_BUNDLE_BYTES, verifySkillBundle } from "./skill-bundle.js";
const lifetime = 30 * 60_000;
const maxChunks = 1024;
function checked(read) {
    try {
        return read();
    }
    catch {
        throw new PlatformHttpError('request/invalid');
    }
}
export class PlatformSkillUploads extends PlatformSkillReview {
    context(actor, now) {
        if ('hostId' in actor) {
            const row = this.store.db.prepare('SELECT owner_id FROM platform_fixed_claims WHERE host_id=?').get(actor.hostId);
            requirePlatform(row, 'permission/denied');
            const accountId = String(row.owner_id);
            const host = { targetKind: 'host', targetId: actor.hostId, accountId };
            const authority = skillAuthority(this.store, host, now);
            return { now, host, who: { accountId, admin: false, subject: json({ host, keyFingerprint: actor.keyFingerprint, authority }) } };
        }
        return { now, who: resourceSubject(this.store, actor, now) };
    }
    authority(ctx, skillId, targets) {
        const item = this.item(ctx.who, skillId, 'suggest');
        const grant = this.store.db.prepare('SELECT revision FROM platform_skill_access WHERE skill_id=? AND subject_id=?')
            .get(skillId, ctx.who.accountId);
        const authority = digest({ grant: grant?.revision ?? null, role: item.role, targets: targets.map(target => {
                requirePlatform(target.accountId === ctx.who.accountId && (!ctx.host || json(target) === json(ctx.host)), 'permission/denied');
                return skillAuthority(this.store, target, ctx.now);
            }) });
        return { authority, item };
    }
    begin(ctx, input) {
        const { who, now, host } = ctx;
        requirePlatform(input.totalBytes <= MAX_BUNDLE_BYTES, 'request/too-large');
        const active = this.store.db.prepare(`SELECT count(*) AS total FROM platform_skill_uploads
      WHERE expires_at>? AND CASE WHEN json_valid(subject) THEN json_extract(subject,'$.accountId') END=?`).get(now, who.accountId);
        requirePlatform(Number(active?.total) < 8, 'rate/limited');
        let skillId, targets;
        if ('newSkill' in input) {
            const data = input.newSkill;
            requirePlatform(data.ownerKind === 'builtin' ? who.admin : data.ownerId === who.accountId, 'permission/denied');
            checked(() => { assertSkillText(data.slug); assertSkillText(data.name); assertSkillText(data.description); });
            targets = data.targets;
            const draft = this.store.db.prepare(`SELECT skill_id FROM platform_skills s WHERE owner_kind=? AND owner_id=? AND slug=?
        AND revision=1 AND upstream_id IS NULL AND current_release_id IS NULL AND name=? AND description=?
        AND NOT EXISTS (SELECT 1 FROM platform_skill_candidates c WHERE c.skill_id=s.skill_id)`)
                .get(data.ownerKind, data.ownerId, data.slug, data.name, data.description);
            skillId = draft ? String(draft.skill_id) : this.insert(data).skillId;
        }
        else {
            skillId = input.skillId;
            targets = host ? [host] : [];
        }
        const { authority, item } = this.authority(ctx, skillId, targets);
        requirePlatform(item.retired_revision === null, 'revision/conflict');
        // A host does not list skills, so it may send 0 for an existing one. Its candidate is fenced by baseReleaseId instead.
        requirePlatform('newSkill' in input || input.expectedRevision === item.revision || (host && input.expectedRevision === 0), 'revision/conflict');
        const binding = { subject: who.subject, accountId: who.accountId, revision: item.revision,
            first: 'newSkill' in input, baseline: item.current_release_id ?? item.base_release_id, targets, authority };
        const uploadId = `upload_${randomBytes(16).toString('hex')}`, expiresAt = now + lifetime;
        this.store.db.prepare('INSERT INTO platform_skill_uploads VALUES (?,?,?,?,?,0,?)')
            .run(uploadId, json(binding), skillId, input.bundleDigest, input.totalBytes, expiresAt);
        return { skillId, result: { uploadId, expiresAt, revision: item.revision, maxChunkBytes: SKILL_MAX_CHUNK_BYTES } };
    }
    active(ctx, uploadId) {
        const row = sqliteGet(this.store, 'SELECT * FROM platform_skill_uploads WHERE upload_id=?', uploadId);
        requirePlatform(row && row.expires_at > ctx.now, 'permission/denied');
        const binding = JSON.parse(row.subject);
        requirePlatform(binding.subject === ctx.who.subject, 'permission/denied');
        const { authority, item } = this.authority(ctx, row.skill_id, binding.targets);
        requirePlatform(authority === binding.authority, 'permission/denied');
        // A new publication keeps the old baseline reviewable as a conflict. Other edits fence the upload.
        requirePlatform(item.revision === binding.revision || binding.baseline !== (item.current_release_id ?? item.base_release_id), 'revision/conflict');
        return { row, binding, item };
    }
    reserve(row, input) {
        const bytes = Buffer.from(input.chunk, 'base64url');
        const { offset, chunkDigest, uploadId } = input;
        requirePlatform(bytes.length && bytes.length <= SKILL_MAX_CHUNK_BYTES && sha256(bytes) === chunkDigest);
        requirePlatform(offset <= row.next_offset && offset + bytes.length <= row.total_bytes, 'revision/conflict');
        const previous = sqliteGet(this.store, 'SELECT * FROM platform_skill_chunks WHERE upload_id=? AND offset=?', uploadId, offset);
        if (previous)
            requirePlatform(previous.bytes === bytes.length && previous.digest === chunkDigest, 'operation/conflict');
        else {
            const count = this.store.db.prepare('SELECT count(*) AS n FROM platform_skill_chunks WHERE upload_id=?').get(uploadId);
            requirePlatform(offset === row.next_offset && Number(count?.n) + 1 + Math.ceil((row.total_bytes - offset - bytes.length) / SKILL_MAX_CHUNK_BYTES) <= maxChunks, 'request/too-large');
            this.store.db.prepare('INSERT INTO platform_skill_chunks VALUES (?,?,?,?)').run(uploadId, offset, bytes.length, chunkDigest);
        }
        return { bytes, part: { offset, bytes: bytes.length, digest: chunkDigest } };
    }
    async clean() {
        const rows = this.store.transaction(now => sqliteAll(this.store, 'SELECT upload_id FROM platform_skill_uploads WHERE expires_at<=? ORDER BY expires_at LIMIT 32', now));
        for (const { upload_id } of rows) {
            try {
                await this.files.discard(upload_id);
            }
            catch {
                continue;
            }
            this.store.transaction(now => this.store.db.prepare('DELETE FROM platform_skill_uploads WHERE upload_id=? AND expires_at<=?').run(upload_id, now));
        }
    }
    async execute(actor, method, data, reauthenticate) {
        const library = 'library' in actor && actor.library === true;
        const channel = 'nodeId' in actor ? 'node' : library ? 'library' : 'hostId' in actor ? 'host' : actor.deviceId ? 'app' : 'admin';
        // Library-only methods do not exist while the switch is off.
        requirePlatform(this.library || (!library && method !== 'kind' && method !== 'inventory'), 'resource/not-found');
        const request = parseSkillRequest(channel, method, data);
        requirePlatform(request);
        // Off, previews and receipts of `kind` are as unknown as before the method existed.
        requirePlatform(this.library || !(('action' in request && request.action === 'kind') || ('method' in request && request.method === 'kind')));
        const managed = ['preview', 'configure', 'review', 'fork', 'rollback', 'remove', 'restore', 'track', 'kind'];
        if (library) {
            requirePlatform(method !== 'status' || ('method' in request && managed.includes(request.method)));
            return this.manage(actor, method, request, reauthenticate);
        }
        if ('nodeId' in actor || method === 'plan' || method === 'download' || method === 'report' || ('method' in request && request.method === 'report')) {
            requirePlatform('hostId' in actor || 'nodeId' in actor, 'permission/denied');
            return new PlatformSkillDelivery(this.store, this.signing, { library: this.library })
                .pull(actor, method, request, reauthenticate);
        }
        if (['list', 'diff', ...managed].includes(method) || ('method' in request && managed.includes(request.method))) {
            requirePlatform(!('hostId' in actor), 'permission/denied');
            return this.manage(actor, method, request, reauthenticate);
        }
        requirePlatform(method === 'begin' || method === 'upload' || method === 'candidate' || method === 'status');
        const input = request;
        const transact = (fn) => this.store.transaction(now => {
            reauthenticate();
            return fn(this.context(actor, now));
        });
        if ('method' in input)
            return transact(ctx => {
                const { method, operationId } = input;
                requirePlatform(['begin', 'upload', 'candidate'].includes(method));
                const old = this.operation(ctx.who.subject, method, operationId);
                if (!old)
                    return { state: 'unknown' };
                this.item(ctx.who, old.skill_id, 'suggest');
                const stored = JSON.parse(old.receipt);
                const result = stored.result ?? stored;
                if (result.state === 'failed')
                    return result;
                if (result.state === 'pending' && !result.candidateId) {
                    const active = this.store.db.prepare('SELECT 1 FROM platform_skill_uploads WHERE upload_id=? AND expires_at>?').get(result.uploadId, ctx.now);
                    return active ? { state: 'pending' } : { state: 'cancelled' };
                }
                return { state: 'succeeded', receipt: { method, operationId, parameterDigest: old.parameter_digest, result } };
            });
        const { operationId } = input, hash = digest(input);
        const lookup = (ctx) => {
            const old = this.operation(ctx.who.subject, method, operationId);
            if (!old)
                return;
            this.item(ctx.who, old.skill_id, 'suggest');
            requirePlatform(old.parameter_digest === hash, 'operation/conflict');
            const stored = JSON.parse(old.receipt);
            const result = stored.result ?? stored;
            if (result.state === 'failed')
                throw new PlatformHttpError(result.error);
            if (result.revision) {
                if ('chunk' in input)
                    this.active(ctx, input.uploadId);
                if ('totalBytes' in input)
                    requirePlatform(result.expiresAt > ctx.now, 'permission/denied');
                return result;
            }
        };
        const save = (ctx, skillId, result, targets) => {
            this.store.db.prepare(`INSERT INTO platform_skill_operations VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(subject,method,operation_id) DO UPDATE SET receipt=excluded.receipt`)
                .run(ctx.who.subject, method, operationId, hash, skillId, json(targets ? { result, targets } : result), ctx.now);
            if ('revision' in result)
                this.store.audit(ctx.now, `skill.${method}`, digest(ctx.who.subject), skillId);
        };
        if ('totalBytes' in input) {
            const result = transact(ctx => {
                const previous = lookup(ctx);
                if (previous)
                    return previous;
                const { skillId, result } = this.begin(ctx, input);
                save(ctx, skillId, result);
                return result;
            });
            await this.clean();
            return result;
        }
        const { uploadId } = input;
        const prepared = transact(ctx => {
            const previous = lookup(ctx);
            if (previous)
                return { previous };
            const { row, binding, item } = this.active(ctx, uploadId);
            save(ctx, row.skill_id, { state: 'pending', uploadId });
            if ('chunk' in input)
                return { ...this.reserve(row, input), row };
            requirePlatform(row.next_offset === row.total_bytes && input.expectedRevision === binding.revision, 'revision/conflict');
            requirePlatform(digest(input.manifest) === input.manifestDigest && input.manifest.slug === item.slug);
            if (binding.first)
                requirePlatform(input.manifest.name === item.name && input.manifest.description === item.description);
            const parts = sqliteAll(this.store, 'SELECT * FROM platform_skill_chunks WHERE upload_id=? ORDER BY offset', uploadId);
            return { row, parts };
        });
        if (prepared.previous)
            return prepared.previous;
        const { row } = prepared;
        try {
            if ('part' in prepared) {
                const { part, bytes } = prepared;
                await this.files.write(uploadId, part, bytes);
                return transact(ctx => {
                    const previous = lookup(ctx);
                    if (previous)
                        return previous;
                    const { row: current, binding } = this.active(ctx, uploadId);
                    const nextOffset = part.offset + part.bytes;
                    requirePlatform(current.next_offset === part.offset || current.next_offset >= nextOffset, 'revision/conflict');
                    this.store.db.prepare('UPDATE platform_skill_uploads SET next_offset=max(next_offset,?) WHERE upload_id=?').run(nextOffset, uploadId);
                    const result = { revision: binding.revision, nextOffset };
                    save(ctx, row.skill_id, result);
                    return result;
                });
            }
            requirePlatform('manifest' in input);
            const bytes = await this.files.assemble(uploadId, prepared.parts, row.total_bytes);
            // Strict first. In library mode local paths are allowed, but never for a Bot executor, which needs plain text.
            const facts = checked(() => {
                try {
                    return verifySkillBundle(bytes);
                }
                catch (error) {
                    if (!this.files.rules.localPaths)
                        throw error;
                    const relaxed = verifySkillBundle(bytes, this.files.rules);
                    requirePlatform(!relaxed.manifest.executors.includes('bot'));
                    return relaxed;
                }
            });
            requirePlatform(facts.bundleDigest === row.bundle_digest && facts.manifestDigest === input.manifestDigest);
            await this.files.retain(uploadId, bytes, facts.bundleDigest);
            const auto = transact(ctx => {
                if (lookup(ctx))
                    return;
                const { item } = this.active(ctx, uploadId);
                // Library: the owner's personal skill on the current baseline, or its first import, publishes automatically.
                if (this.libraryOwned(ctx.who, item)) {
                    if ((item.current_release_id ?? null) !== (input.baseReleaseId ?? null))
                        return;
                }
                else if (ctx.host || item.publish_mode !== 'auto' || item.current_release_id !== input.baseReleaseId)
                    return;
                return this.checkDependencies(ctx.who, item.skill_id, facts.manifest);
            });
            const checks = [];
            if (auto) {
                checks.push((await this.files.inspect({ manifest_digest: facts.manifestDigest, tree_digest: facts.treeDigest,
                    bundle_digest: facts.bundleDigest, bytes: bytes.length })).recheck);
                for (const dep of auto)
                    checks.push((await this.files.inspect(dep)).recheck);
            }
            return transact(ctx => {
                const previous = lookup(ctx);
                if (previous)
                    return previous;
                const { item, binding } = this.active(ctx, uploadId);
                const base = item.current_release_id ?? item.base_release_id;
                requirePlatform(item.revision === binding.revision || (input.baseReleaseId ?? null) !== base, 'revision/conflict');
                const candidate = { ...facts, skillId: item.skill_id, operationId, expectedRevision: item.revision,
                    bytes: bytes.length, ...(input.baseReleaseId ? { baseReleaseId: input.baseReleaseId } : {}) };
                const synced = this.syncedCandidate(ctx.who, candidate);
                if (synced) {
                    save(ctx, item.skill_id, synced, binding.targets);
                    this.store.db.prepare('UPDATE platform_skill_uploads SET expires_at=0 WHERE upload_id=?').run(uploadId);
                    return synced;
                }
                const deps = this.checkDependencies(ctx.who, item.skill_id, facts.manifest);
                const result = this.insertCandidate(ctx.who, { ...facts, skillId: item.skill_id, operationId, expectedRevision: item.revision,
                    bytes: bytes.length, ...(input.baseReleaseId ? { baseReleaseId: input.baseReleaseId } : {}) });
                let saved = result;
                if (auto && result.state === 'pending' && JSON.stringify(auto) === JSON.stringify(deps)) {
                    for (const check of checks)
                        check();
                    const release = this.autoPublish(ctx.who, { action: 'publish', operationId, skillId: item.skill_id,
                        candidateId: result.candidateId, expectedRevision: item.revision }, ctx.now);
                    for (const check of checks)
                        check();
                    if (release?.releaseId)
                        saved = { ...result, state: 'published', revision: release.revision, releaseId: release.releaseId };
                }
                save(ctx, item.skill_id, saved, binding.targets);
                this.store.db.prepare('UPDATE platform_skill_uploads SET expires_at=0 WHERE upload_id=?').run(uploadId);
                return saved;
            });
        }
        catch (error) {
            // Another concurrent retry may already have committed and removed the temporary files.
            if (error.code === 'ENOENT') {
                const previous = transact(lookup);
                if (previous)
                    return previous;
            }
            // Never overwrite a successful commit if its acknowledgement was lost.
            if (error instanceof PlatformHttpError && ['request/invalid', 'revision/conflict', 'permission/denied'].includes(error.code)) {
                this.store.transaction(() => this.store.db.prepare(`UPDATE platform_skill_operations SET receipt=?
          WHERE subject=? AND method=? AND operation_id=? AND parameter_digest=?
          AND json_extract(receipt,'$.uploadId')=? AND json_extract(receipt,'$.state')='pending'`)
                    .run(json({ state: 'failed', error: error.code }), JSON.parse(row.subject).subject, method, operationId, hash, uploadId));
            }
            throw error;
        }
        finally {
            if ('manifest' in input)
                await this.clean();
        }
    }
}
