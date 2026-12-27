import { randomBytes } from 'node:crypto';
import { BOT_GROUP_PUSH_KINDS, BOT_WEBHOOK_KINDS, PLATFORM_CLOCK_TOLERANCE_MS, PUSH_AUTHORIZATION_LIFETIME_MS, PUSH_KINDS, PUSH_MAX_RECIPIENTS, WEBHOOK_MAX_PER_ACCOUNT, isWebhookId, parseWebhookSaveRequest, platformCanonicalJson, } from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform } from "./platform-common.js";
import { buildWebhookRequest, evaluateWebhookResponse } from "./platform-webhook-format.js";
import { createSecureWebhookTransport, maskWebhookUrl, parseWebhookUrl } from "./platform-webhook-net.js";
const MAX_WEBHOOKS_GLOBAL = 4_096;
const MAX_DELIVERIES = 8_192;
const CLAIM_MS = 15_000;
export const MAX_WEBHOOK_ATTEMPTS = 4;
const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];
const DELIVERY_LEDGERS = {
    dsh: { deliveries: 'platform_webhook_deliveries', events: 'platform_push_events', eventKey: 'host_id,event_id' },
    bot: { deliveries: 'platform_bot_webhook_deliveries', events: 'platform_bot_push_events', eventKey: 'node_id,event_id' },
    botGroup: { deliveries: 'platform_bot_group_webhook_deliveries', events: 'platform_bot_group_push_events', eventKey: 'node_id,event_id' },
};
const opaqueId = (prefix) => prefix + randomBytes(24).toString('base64url');
function parseJsonStringArray(raw) {
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
    }
    catch {
        return [];
    }
}
function toView(row) {
    return {
        webhookId: row.webhook_id,
        name: row.name,
        channel: row.channel,
        urlMask: row.url_mask,
        hasSecret: row.secret !== null && row.secret.length > 0,
        enabled: row.enabled === 1,
        hostIds: parseJsonStringArray(row.host_ids),
        kinds: parseJsonStringArray(row.kinds),
        ...(row.include_bots !== null ? { includeBots: row.include_bots === 1 } : {}),
        ...(row.bot_kinds !== null ? { botKinds: parseJsonStringArray(row.bot_kinds) } : {}),
        ...(row.include_groups !== null ? { includeGroups: row.include_groups === 1 } : {}),
        ...(row.group_kinds !== null ? { groupKinds: parseJsonStringArray(row.group_kinds) } : {}),
        whenOfflineOnly: row.when_offline_only === 1,
        cooldownSeconds: row.cooldown_seconds,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        consecutiveFailures: row.consecutive_failures,
        circuitOpenUntil: row.circuit_open_until,
        lastDeliveredAt: row.last_delivered_at,
        lastFailedAt: row.last_failed_at,
        lastErrorCode: row.last_error_code,
    };
}
function webhookMatchesHost(row, hostId) {
    const hostIds = parseJsonStringArray(row.host_ids);
    return hostIds.length === 0 || hostIds.includes(hostId);
}
function webhookMatchesKind(row, kind) {
    return parseJsonStringArray(row.kinds).includes(kind);
}
function circuitBackoffMs(consecutiveFailures) {
    const idx = Math.min(Math.max(0, consecutiveFailures - CIRCUIT_BREAKER_THRESHOLD), CIRCUIT_BACKOFF_MS.length - 1);
    return CIRCUIT_BACKOFF_MS[idx];
}
const sameSet = (a, b) => a.length === b.length && a.every(item => b.includes(item));
export function effectiveWebhookEvents(item, prior) {
    // Match the legacy routing in PlatformBotPush without changing nullable stored settings.
    const bots = item.includeBots === undefined
        ? BOT_WEBHOOK_KINDS.filter(kind => !item.hostIds.length && item.kinds.includes(kind === 'bot/confirm-request' ? 'approval/request' : 'session/turn-ended'))
        : item.includeBots ? item.botKinds ?? prior?.botKinds ?? BOT_WEBHOOK_KINDS : [];
    const groups = item.includeGroups ? item.groupKinds ?? prior?.groupKinds ?? BOT_GROUP_PUSH_KINDS : [];
    return { bots, groups };
}
export function webhookImpact(old, input) {
    if (!old)
        return { changedTarget: false, reuse: false, wider: false, scope: false };
    const changedTarget = input.channel !== old.channel || input.url !== null;
    const reuse = changedTarget && old.hasSecret && !input.clearSecret && input.secret === null;
    const wider = !!old.hostIds.length && (!input.hostIds.length || input.hostIds.some(id => !old.hostIds.includes(id)));
    const before = effectiveWebhookEvents(old), after = effectiveWebhookEvents(input, old);
    const scope = !sameSet(old.hostIds, input.hostIds) || input.kinds.some(kind => !old.kinds.includes(kind))
        || after.bots.some(kind => !before.bots.includes(kind)) || after.groups.some(kind => !before.groups.includes(kind));
    return { changedTarget, reuse, wider, scope };
}
export function webhookPushEnabledFromEnv(env = process.env) {
    const value = env.CETUS_WEBHOOK_PUSH_DISABLED?.trim().toLowerCase();
    return value !== '1' && value !== 'true' && value !== 'yes';
}
export class PlatformWebhook {
    enabled;
    transport;
    store;
    control;
    hasOnlineAppStream;
    constructor(store, control, options = {}) {
        this.store = store;
        this.control = control;
        this.enabled = options.enabled ?? true;
        this.transport = options.transport ?? createSecureWebhookTransport();
        this.hasOnlineAppStream = options.hasOnlineAppStream;
    }
    get(sql, ...args) {
        return this.store.db.prepare(sql).get(...args);
    }
    all(sql, ...args) {
        return this.store.db.prepare(sql).all(...args);
    }
    run(sql, ...args) {
        return this.store.db.prepare(sql).run(...args);
    }
    requireActiveAccount(accountId) {
        const row = this.get('SELECT status FROM platform_users WHERE account_id=?', accountId);
        requirePlatform(row?.status === 'active', 'permission/denied');
    }
    webhookForAccount(accountId, webhookId) {
        requirePlatform(isWebhookId(webhookId));
        const row = this.get('SELECT * FROM platform_push_webhooks WHERE webhook_id=? AND account_id=?', webhookId, accountId);
        requirePlatform(row, 'resource/not-found');
        return row;
    }
    list(accountId) {
        return this.store.transaction(() => {
            this.requireActiveAccount(accountId);
            const rows = this.all('SELECT * FROM platform_push_webhooks WHERE account_id=? ORDER BY created_at ASC, webhook_id ASC', accountId);
            return {
                schemaVersion: 1,
                enabled: this.enabled,
                maxPerAccount: WEBHOOK_MAX_PER_ACCOUNT,
                webhooks: rows.map(toView),
            };
        });
    }
    // Audit IDs increase even for writes in the same millisecond. Check only newer writes to
    // this object (or creations by this account), including changes made from the App.
    consoleRevision() {
        return this.get('SELECT coalesce(max(id),0) AS id FROM platform_audit').id;
    }
    checkConsoleRevision(accountId, webhookId, revision) {
        requirePlatform(Number.isSafeInteger(revision) && revision >= 0 && revision <= this.consoleRevision());
        const changed = webhookId === null
            ? this.get(`SELECT 1 FROM platform_audit WHERE id>? AND actor=? AND event='webhook.create' LIMIT 1`, revision, accountId)
            : this.get(`SELECT 1 FROM platform_audit WHERE id>? AND actor=? AND subject=?
          AND event IN ('webhook.update','webhook.create','webhook.delete') LIMIT 1`, revision, accountId, webhookId);
        requirePlatform(!changed, 'revision/conflict');
    }
    save(accountId, rawInput, guard) {
        requirePlatform(this.enabled, 'authority/unavailable');
        const input = parseWebhookSaveRequest(rawInput);
        requirePlatform(input);
        return this.store.transaction(now => {
            this.requireActiveAccount(accountId);
            const existing = input.webhookId === null ? null : this.webhookForAccount(accountId, input.webhookId);
            const prior = existing && toView(existing);
            if (guard) {
                this.checkConsoleRevision(accountId, input.webhookId, guard.revision);
                const impact = webhookImpact(prior ?? undefined, input);
                requirePlatform(!impact.scope || guard.confirmScope);
                requirePlatform(!impact.reuse || guard.confirmReuse);
            }
            const allowedHostIds = new Set(this.control.instances(accountId, false).map(item => item.hostId));
            for (const id of input.hostIds) {
                // A retained, no-longer-eligible selection stays inert. Only a new selection needs a live grant.
                if (guard && prior?.hostIds.includes(id))
                    continue;
                requirePlatform(allowedHostIds.has(id) && (!guard || this.control.webhookAccountEligibility(id, accountId, now)), 'permission/denied');
            }
            const sortedHostIds = [...input.hostIds].sort();
            const sortedKinds = PUSH_KINDS.filter(kind => input.kinds.includes(kind));
            const nextIncludeBots = (value) => input.includeBots === undefined ? value : (input.includeBots ? 1 : 0);
            const nextBotKinds = (value) => {
                if (input.botKinds !== undefined) {
                    if (guard && prior?.includeBots && sameSet(prior.botKinds ?? BOT_WEBHOOK_KINDS, input.botKinds))
                        return value;
                    return platformCanonicalJson(BOT_WEBHOOK_KINDS.filter(kind => input.botKinds.includes(kind)));
                }
                if (input.includeBots === true && value === null && !(guard && prior?.includeBots)) {
                    return platformCanonicalJson([...BOT_WEBHOOK_KINDS]);
                }
                return value;
            };
            const nextIncludeGroups = (value) => input.includeGroups === undefined ? value : (input.includeGroups ? 1 : 0);
            const nextGroupKinds = (value) => {
                if (input.groupKinds !== undefined) {
                    if (guard && prior?.includeGroups && sameSet(prior.groupKinds ?? BOT_GROUP_PUSH_KINDS, input.groupKinds))
                        return value;
                    return platformCanonicalJson(BOT_GROUP_PUSH_KINDS.filter(kind => input.groupKinds.includes(kind)));
                }
                if (input.includeGroups === true && value === null && !(guard && prior?.includeGroups)) {
                    return platformCanonicalJson([...BOT_GROUP_PUSH_KINDS]);
                }
                return value;
            };
            if (!existing) {
                requirePlatform(input.url !== null);
                const parsedUrl = parseWebhookUrl(input.url);
                requirePlatform(parsedUrl !== null);
                const canonicalUrl = parsedUrl.toString();
                const secret = input.secret ?? null;
                if (input.channel === 'gotify')
                    requirePlatform(secret !== null && secret.length > 0);
                const count = this.get('SELECT count(*) AS count FROM platform_push_webhooks WHERE account_id=?', accountId);
                requirePlatform(count && count.count < WEBHOOK_MAX_PER_ACCOUNT, 'rate/limited');
                const total = this.get('SELECT count(*) AS count FROM platform_push_webhooks');
                requirePlatform(total && total.count < MAX_WEBHOOKS_GLOBAL, 'rate/limited');
                const webhookId = platformId('wh_');
                const urlMask = maskWebhookUrl(canonicalUrl);
                this.run(`INSERT INTO platform_push_webhooks(
            webhook_id,account_id,name,channel,url,url_mask,secret,enabled,host_ids,kinds,
            when_offline_only,cooldown_seconds,created_at,updated_at,enabled_at,consecutive_failures,
            include_bots,bot_kinds,include_groups,group_kinds
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`, webhookId, accountId, input.name, input.channel, canonicalUrl, urlMask, secret, input.enabled ? 1 : 0, platformCanonicalJson(sortedHostIds), platformCanonicalJson(sortedKinds), input.whenOfflineOnly ? 1 : 0, input.cooldownSeconds, now, now, now, nextIncludeBots(null), nextBotKinds(null), nextIncludeGroups(null), nextGroupKinds(null));
                this.store.audit(now, 'webhook.create', accountId, webhookId, platformCanonicalJson({ channel: input.channel, enabled: input.enabled }));
                return { schemaVersion: 1, webhook: toView(this.webhookForAccount(accountId, webhookId)) };
            }
            let nextUrl = existing.url;
            let nextUrlMask = existing.url_mask;
            if (input.url !== null) {
                const parsedUrl = parseWebhookUrl(input.url);
                requirePlatform(parsedUrl !== null);
                nextUrl = parsedUrl.toString();
                nextUrlMask = maskWebhookUrl(nextUrl);
            }
            const nextSecret = input.clearSecret ? null : (input.secret !== null ? input.secret : existing.secret);
            if (input.channel === 'gotify')
                requirePlatform(nextSecret !== null && nextSecret.length > 0);
            const endpointChanged = nextUrl !== existing.url || input.channel !== existing.channel || (existing.enabled === 0 && input.enabled);
            const nextEnabledAt = endpointChanged ? now : existing.enabled_at;
            const includeBots = nextIncludeBots(existing.include_bots);
            const botKinds = nextBotKinds(existing.bot_kinds);
            const includeGroups = nextIncludeGroups(existing.include_groups);
            const groupKinds = nextGroupKinds(existing.group_kinds);
            this.run(`UPDATE platform_push_webhooks SET
          name=?,channel=?,url=?,url_mask=?,secret=?,enabled=?,host_ids=?,kinds=?,
          when_offline_only=?,cooldown_seconds=?,updated_at=?,enabled_at=?,
          consecutive_failures=0,circuit_open_until=NULL,last_error_code=NULL,
          include_bots=?,bot_kinds=?,include_groups=?,group_kinds=?
         WHERE webhook_id=? AND account_id=?`, input.name, input.channel, nextUrl, nextUrlMask, nextSecret, input.enabled ? 1 : 0, guard && prior && sameSet(prior.hostIds, sortedHostIds) ? existing.host_ids : platformCanonicalJson(sortedHostIds), guard && prior && sameSet(prior.kinds, sortedKinds) ? existing.kinds : platformCanonicalJson(sortedKinds), input.whenOfflineOnly ? 1 : 0, input.cooldownSeconds, now, nextEnabledAt, includeBots, botKinds, includeGroups, groupKinds, existing.webhook_id, accountId);
            if (!input.enabled || endpointChanged) {
                this.invalidateWebhookDeliveries(existing.webhook_id);
            }
            this.store.audit(now, 'webhook.update', accountId, existing.webhook_id, platformCanonicalJson({ channel: input.channel, enabled: input.enabled }));
            return { schemaVersion: 1, webhook: toView(this.webhookForAccount(accountId, existing.webhook_id)) };
        });
    }
    remove(accountId, webhookId, revision) {
        return this.store.transaction(now => {
            this.requireActiveAccount(accountId);
            requirePlatform(isWebhookId(webhookId));
            if (revision !== undefined)
                this.checkConsoleRevision(accountId, webhookId, revision);
            const result = this.run('DELETE FROM platform_push_webhooks WHERE webhook_id=? AND account_id=?', webhookId, accountId);
            requirePlatform(result.changes === 1, 'resource/not-found');
            this.store.audit(now, 'webhook.delete', accountId, webhookId);
            return { schemaVersion: 1, deleted: true, webhookId };
        });
    }
    async test(accountId, webhookId, signal, revision) {
        requirePlatform(this.enabled, 'authority/unavailable');
        requirePlatform(isWebhookId(webhookId));
        this.store.rate(`webhook:test:${accountId}`, 5, 60_000);
        this.store.rate(`webhook:test-hook:${webhookId}`, 1, 10_000);
        const snapshot = this.store.transaction(now => {
            this.requireActiveAccount(accountId);
            const row = this.webhookForAccount(accountId, webhookId);
            if (revision !== undefined)
                this.checkConsoleRevision(accountId, webhookId, revision);
            const hosts = this.control.instances(accountId, false);
            const configuredIds = parseJsonStringArray(row.host_ids);
            const sampleHost = hosts.find(h => (!configuredIds.length || configuredIds.includes(h.hostId))
                && this.control.webhookAccountEligibility(h.hostId, accountId, now));
            const hostId = sampleHost?.hostId ?? `h_${'0'.repeat(32)}`;
            const hostDisplayName = sampleHost ? this.control.hostDisplayName(sampleHost.hostId) : '测试电脑';
            return { row, hostId, hostDisplayName, now, revision: this.consoleRevision() };
        });
        const req = buildWebhookRequest(snapshot.row.channel, snapshot.row.url, snapshot.row.secret, {
            kind: 'webhook/test',
            hostId: snapshot.hostId,
            hostDisplayName: snapshot.hostDisplayName,
            occurredAt: snapshot.now,
            expiresAt: snapshot.now + 60_000,
            deliveryId: opaqueId('wd_'),
        }, snapshot.now);
        const effectiveSignal = signal ?? AbortSignal.timeout(10_000);
        const httpResult = await this.transport.send(req, effectiveSignal);
        const evaluation = evaluateWebhookResponse(snapshot.row.channel, httpResult);
        const ok = evaluation.outcome === 'accepted';
        const webhook = this.store.transaction(now => {
            const current = this.get('SELECT * FROM platform_push_webhooks WHERE webhook_id=? AND account_id=?', webhookId, accountId);
            requirePlatform(current, 'resource/not-found');
            // A late reply from an old target cannot clear a different configuration's circuit breaker.
            this.checkConsoleRevision(accountId, webhookId, snapshot.revision);
            if (ok) {
                this.recordAccepted(webhookId, now);
            }
            else {
                this.run(`UPDATE platform_push_webhooks SET last_failed_at=?,last_error_code=? WHERE webhook_id=?`, now, evaluation.errorCode, webhookId);
            }
            this.store.audit(now, 'webhook.test', accountId, webhookId, platformCanonicalJson({ ok, errorCode: evaluation.errorCode, httpStatus: evaluation.httpStatus }));
            return toView(this.webhookForAccount(accountId, webhookId));
        });
        return {
            schemaVersion: 1,
            webhookId,
            ok,
            errorCode: evaluation.errorCode,
            httpStatus: evaluation.httpStatus,
            webhook,
        };
    }
    /**
     * Trust health transition alert. Delivered best-effort to enabled webhooks of
     * active ADMIN accounts only, regardless of their event-kind filter. The body
     * carries only the level and remaining time; never kids, paths or errors.
     */
    notifyTrustHealth(previous, status) {
        if (!this.enabled)
            return;
        const rows = this.store.transaction(() => this.all(`SELECT w.* FROM platform_push_webhooks w
      JOIN platform_users u ON u.account_id=w.account_id
      WHERE w.enabled=1 AND u.status='active' AND u.role='admin' AND (w.circuit_open_until IS NULL OR w.circuit_open_until<=?)
      ORDER BY w.created_at`, status.now));
        const hours = Math.max(0, Math.floor((status.impactAt - status.now) / 3_600_000));
        const summary = status.level === 'green'
            ? `签名信任已恢复正常（${previous} → green）。`
            : `签名信任状态：${status.level}（${previous} → ${status.level}），约 ${hours} 小时后影响业务。请登录 Gateway 管理台查看“签名与信任”页。`;
        for (const row of rows) {
            const req = buildWebhookRequest(row.channel, row.url, row.secret, {
                kind: 'system/trust', hostId: `h_${'0'.repeat(32)}`, hostDisplayName: 'Cetus Gateway', occurredAt: status.now,
                expiresAt: status.now + 3_600_000, deliveryId: opaqueId('wd_'), systemSummary: summary,
            }, status.now);
            void this.transport.send(req, AbortSignal.timeout(10_000)).then(result => {
                const evaluation = evaluateWebhookResponse(row.channel, result);
                this.store.transaction(now => this.store.audit(now, 'webhook.trust-alert', 'local:planner', row.webhook_id, platformCanonicalJson({ level: status.level, ok: evaluation.outcome === 'accepted', errorCode: evaluation.errorCode })));
            }).catch(() => undefined);
        }
    }
    accountRecipients(hostId, kind, now) {
        if (!this.enabled)
            return [];
        const hooks = this.all(`SELECT * FROM platform_push_webhooks WHERE enabled=1 AND (circuit_open_until IS NULL OR circuit_open_until<=?) ORDER BY account_id`, now);
        const accountIds = new Set();
        for (const hook of hooks) {
            if (accountIds.has(hook.account_id))
                continue;
            if (!webhookMatchesHost(hook, hostId) || !webhookMatchesKind(hook, kind))
                continue;
            if (this.control.webhookAccountEligibility(hostId, hook.account_id, now)) {
                accountIds.add(hook.account_id);
            }
        }
        const sorted = [...accountIds].sort();
        requirePlatform(sorted.length <= PUSH_MAX_RECIPIENTS, 'rate/limited');
        return sorted.map(accountId => ({ accountId }));
    }
    enqueueForEvent(hostId, input, now) {
        const existingRows = this.all('SELECT * FROM platform_webhook_deliveries WHERE host_id=? AND event_id=?', hostId, input.eventId);
        const existingByHook = new Map(existingRows.map(row => [row.webhook_id, row]));
        const allowed = new Set();
        const additions = [];
        if (this.enabled) {
            const authorizations = input.authorization.accountAuthorizations ?? [];
            for (const { accountId, online } of authorizations) {
                const elig = this.control.webhookAccountEligibility(hostId, accountId, now);
                if (!elig || elig.policyRevision !== input.authorization.policyRevision)
                    continue;
                const hooks = this.all(`SELECT * FROM platform_push_webhooks WHERE account_id=? AND enabled=1`, accountId);
                for (const hook of hooks) {
                    if (hook.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS)
                        continue;
                    if (!webhookMatchesHost(hook, hostId) || !webhookMatchesKind(hook, input.kind))
                        continue;
                    if (hook.when_offline_only === 1 && (online || this.hasOnlineAppStream?.(accountId) === true))
                        continue;
                    if (hook.circuit_open_until !== null && hook.circuit_open_until > now)
                        continue;
                    const prior = existingByHook.get(hook.webhook_id);
                    if (!prior) {
                        if (hook.cooldown_seconds > 0 && hook.last_delivered_at !== null
                            && now - hook.last_delivered_at < hook.cooldown_seconds * 1000)
                            continue;
                        additions.push({
                            hook,
                            accountEpoch: elig.accountEpoch,
                            hostEpoch: elig.hostEpoch,
                            membershipEpoch: elig.membershipEpoch,
                        });
                    }
                    else if (prior.account_epoch === elig.accountEpoch && prior.host_epoch === elig.hostEpoch
                        && prior.membership_epoch === elig.membershipEpoch) {
                        allowed.add(prior.delivery_id);
                    }
                }
            }
        }
        for (const row of existingRows) {
            if (allowed.has(row.delivery_id) || row.state === 'invalidated' || row.state === 'accepted' || row.state === 'failed')
                continue;
            this.invalidateDelivery(row.delivery_id);
        }
        if (additions.length > 0) {
            const count = this.get('SELECT count(*) AS count FROM platform_webhook_deliveries');
            requirePlatform(count && count.count + additions.length <= MAX_DELIVERIES, 'rate/limited');
        }
        for (const item of additions) {
            this.run(`INSERT INTO platform_webhook_deliveries(
          delivery_id,host_id,event_id,webhook_id,account_id,account_epoch,host_epoch,membership_epoch,state,next_at
        ) VALUES(?,?,?,?,?,?,?,?,'queued',?)`, opaqueId('wd_'), hostId, input.eventId, item.hook.webhook_id, item.hook.account_id, item.accountEpoch, item.hostEpoch, item.membershipEpoch, now);
        }
    }
    eventStats(hostId, eventId) {
        return this.get(`SELECT
      count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
      count(accepted_at) AS accepted,
      count(CASE WHEN state IN ('invalidated','failed') THEN 1 END) AS invalidated
      FROM platform_webhook_deliveries WHERE host_id=? AND event_id=?`, hostId, eventId);
    }
    revokeEvent(hostId, eventId) {
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE host_id=? AND event_id=? AND state IN ('queued','sending')`, hostId, eventId);
    }
    invalidateByAcl(hostId, sessionId, revision) {
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE host_id=? AND state IN ('queued','sending') AND event_id IN (
        SELECT event_id FROM platform_push_events WHERE host_id=? AND session_id=? AND acl_revision<?
      )`, hostId, hostId, sessionId, revision);
    }
    reap(now) {
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE state IN ('queued','sending') AND EXISTS (
        SELECT 1 FROM platform_push_events e WHERE e.host_id=platform_webhook_deliveries.host_id
          AND e.event_id=platform_webhook_deliveries.event_id AND (e.expires_at<=? OR e.revoked=1)
      )`, now);
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE state IN ('queued','sending') AND EXISTS (
        SELECT 1 FROM platform_users u WHERE u.account_id=platform_webhook_deliveries.account_id
          AND (u.status<>'active' OR u.account_epoch<>platform_webhook_deliveries.account_epoch)
      )`);
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE state IN ('queued','sending') AND EXISTS (
        SELECT 1 FROM platform_push_webhooks w WHERE w.webhook_id=platform_webhook_deliveries.webhook_id AND w.enabled=0
      )`);
    }
    invalidateWebhookDeliveries(webhookId) {
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE webhook_id=? AND state IN ('queued','sending')`, webhookId);
        this.run(`UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE webhook_id=? AND state IN ('queued','sending')`, webhookId);
        this.run(`UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE webhook_id=? AND state IN ('queued','sending')`, webhookId);
    }
    invalidateDelivery(deliveryId) {
        this.run(`UPDATE platform_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
    }
    authorizeDelivery(row, now) {
        if (!this.enabled || row.state === 'invalidated' || row.state === 'accepted' || row.state === 'failed')
            return null;
        const event = this.get('SELECT * FROM platform_push_events WHERE host_id=? AND event_id=?', row.host_id, row.event_id);
        if (!event?.kind || !event.session_id || event.revoked || event.expires_at <= now
            || event.authorized_until === null || event.authorized_until <= now || event.policy_revision === null)
            return null;
        if (event.acl_revision !== null) {
            const acl = this.get('SELECT revision FROM platform_push_acl WHERE host_id=? AND session_id=?', row.host_id, event.session_id);
            if (acl?.revision !== event.acl_revision)
                return null;
        }
        const hook = this.get('SELECT * FROM platform_push_webhooks WHERE webhook_id=?', row.webhook_id);
        if (!hook || hook.enabled !== 1 || hook.account_id !== row.account_id)
            return null;
        if (!webhookMatchesHost(hook, row.host_id) || !webhookMatchesKind(hook, event.kind))
            return null;
        if (hook.circuit_open_until !== null && hook.circuit_open_until > now)
            return null;
        const elig = this.control.webhookAccountEligibility(row.host_id, row.account_id, now);
        if (!elig || elig.policyRevision !== event.policy_revision
            || elig.accountEpoch !== row.account_epoch || elig.hostEpoch !== row.host_epoch || elig.membershipEpoch !== row.membership_epoch)
            return null;
        return {
            event,
            hook,
            expiresAt: Math.min(event.expires_at, event.authorized_until, elig.expiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS),
        };
    }
    claim() {
        if (!this.enabled)
            return null;
        const now = this.store.trustedNow();
        const due = `SELECT d.* FROM platform_webhook_deliveries d JOIN platform_push_events e USING(host_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.authorized_until>? AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
        if (!this.get(due, now, now, now, now))
            return null;
        return this.store.transaction(time => {
            const row = this.get(due, time, time, time, time);
            if (!row)
                return null;
            if (row.attempts >= MAX_WEBHOOK_ATTEMPTS || !this.authorizeDelivery(row, time)) {
                this.invalidateDelivery(row.delivery_id);
                return null;
            }
            const attemptId = opaqueId('wa_');
            this.run(`UPDATE platform_webhook_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1
        WHERE delivery_id=?`, time + CLAIM_MS, attemptId, row.delivery_id);
            return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1 };
        });
    }
    /** Call after rechecking the delivery and while still inside the dispatch transaction. */
    reserveDelivery(source, claim, webhookId, now) {
        try {
            this.store.rate(`webhook:send:${webhookId}`, 20, 60_000);
            return true;
        }
        catch (error) {
            if (!(error instanceof PlatformHttpError && error.code === 'rate/limited'))
                throw error;
            // No provider call was made. Keep the retry allowance for actual dispatches.
            this.run(`UPDATE ${DELIVERY_LEDGERS[source].deliveries}
        SET state='queued',claim_until=NULL,attempt_id=NULL,attempts=attempts-1,next_at=?
        WHERE delivery_id=? AND state='sending' AND attempt_id=?`, now + 5_000, claim.deliveryId, claim.attemptId);
            return false;
        }
    }
    prepareDispatch(claim) {
        return this.store.transaction(now => {
            const row = this.get('SELECT * FROM platform_webhook_deliveries WHERE delivery_id=?', claim.deliveryId);
            if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId)
                return null;
            const event = this.get('SELECT * FROM platform_push_events WHERE host_id=? AND event_id=?', row.host_id, row.event_id);
            if (event?.authorized_until !== null && event?.authorized_until !== undefined && event.authorized_until <= now && event.expires_at > now) {
                this.run(`UPDATE platform_webhook_deliveries SET state='queued',claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`, now, row.delivery_id);
                return null;
            }
            const live = this.authorizeDelivery(row, now);
            if (!live || live.expiresAt <= now || !live.event.kind) {
                this.invalidateDelivery(row.delivery_id);
                return null;
            }
            if (!this.reserveDelivery('dsh', claim, live.hook.webhook_id, now))
                return null;
            this.run('UPDATE platform_webhook_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?', now, row.delivery_id);
            const hostDisplayName = this.control.hostDisplayName(row.host_id);
            const request = buildWebhookRequest(live.hook.channel, live.hook.url, live.hook.secret, {
                kind: live.event.kind,
                hostId: row.host_id,
                hostDisplayName,
                occurredAt: now,
                expiresAt: live.expiresAt,
                deliveryId: row.delivery_id,
            }, now);
            return { channel: live.hook.channel, request };
        });
    }
    recordAccepted(webhookId, now) {
        this.run(`UPDATE platform_push_webhooks SET consecutive_failures=0,circuit_open_until=NULL,last_error_code=NULL,last_delivered_at=?
      WHERE webhook_id=?`, now, webhookId);
    }
    finishDelivery(source, claim, evaluation) {
        const { deliveries, events, eventKey } = DELIVERY_LEDGERS[source];
        this.store.transaction(now => {
            const row = this.get(`SELECT d.webhook_id, e.expires_at
        FROM ${deliveries} d JOIN ${events} e USING(${eventKey})
        WHERE d.delivery_id=? AND d.state='sending' AND d.attempt_id=?`, claim.deliveryId, claim.attemptId);
            if (!row)
                return;
            if (evaluation.outcome === 'accepted') {
                this.run(`UPDATE ${deliveries} SET state='accepted',accepted_at=?,error_code=NULL,claim_until=NULL,attempt_id=NULL
          WHERE delivery_id=?`, now, claim.deliveryId);
                this.recordAccepted(row.webhook_id, now);
                return;
            }
            if (evaluation.outcome === 'retry' && claim.attempts < MAX_WEBHOOK_ATTEMPTS) {
                const providerDelay = Number.isSafeInteger(evaluation.retryAfterMs) ? Math.max(0, evaluation.retryAfterMs) : 0;
                const delay = Math.max(providerDelay, 2_000 * 2 ** (claim.attempts - 1));
                if (delay < row.expires_at - now) {
                    this.run(`UPDATE ${deliveries} SET state='queued',error_code=?,claim_until=NULL,attempt_id=NULL,next_at=?
            WHERE delivery_id=?`, evaluation.errorCode, now + delay, claim.deliveryId);
                    return;
                }
            }
            this.run(`UPDATE ${deliveries} SET state='failed',error_code=?,claim_until=NULL,attempt_id=NULL
        WHERE delivery_id=?`, evaluation.errorCode, claim.deliveryId);
            const hook = this.get('SELECT consecutive_failures FROM platform_push_webhooks WHERE webhook_id=?', row.webhook_id);
            if (!hook)
                return;
            const failures = hook.consecutive_failures + 1;
            const circuitUntil = failures >= CIRCUIT_BREAKER_THRESHOLD ? now + circuitBackoffMs(failures) : null;
            this.run(`UPDATE platform_push_webhooks SET consecutive_failures=?,circuit_open_until=?,last_failed_at=?,last_error_code=?
        WHERE webhook_id=?`, failures, circuitUntil, now, circuitUntil ? 'circuit_open' : evaluation.errorCode, row.webhook_id);
        });
    }
    async deliverClaim(source, claim, prepared, stoppingSignal) {
        const signal = AbortSignal.any([stoppingSignal, AbortSignal.timeout(10_000)]);
        let evaluation;
        try {
            const httpResult = await this.transport.send(prepared.request, signal);
            evaluation = evaluateWebhookResponse(prepared.channel, httpResult);
        }
        catch {
            evaluation = { outcome: 'retry', errorCode: 'network_error', httpStatus: null };
        }
        if (!stoppingSignal.aborted)
            this.finishDelivery(source, claim, evaluation);
    }
    async drainOne(stoppingSignal) {
        if (!this.enabled || stoppingSignal.aborted)
            return false;
        const claim = this.claim();
        if (!claim)
            return false;
        const prepared = this.prepareDispatch(claim);
        if (prepared)
            await this.deliverClaim('dsh', claim, prepared, stoppingSignal);
        return true;
    }
}
