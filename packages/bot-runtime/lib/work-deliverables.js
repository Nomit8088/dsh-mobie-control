import { isDeepStrictEqual } from 'node:util';
import { BOT_CAP_BROWSER, BotError, checkBotWorkAccess } from '@dsh-mobile/protocol';
import { privateApprovalEnabled, privateRecordsEnabled } from "./private-service.js";
import { natural } from "./work-evidence.js";
const hostId = 'bot-local';
const textTypes = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);
const deny = () => new BotError('permission/denied');
/** Match the browser's entire native result to the one registration observed inside execute(). */
export function matchesDelivery(tool, file, path, result) {
    const { deliverableId, mimeType: mediaType, bytes: byteLength, sha256, fileName } = file;
    if (!byteLength || !result || typeof result !== 'object')
        return false;
    if (tool === 'bot_browser_download')
        return !!path && isDeepStrictEqual(result, { deliverableId, mediaType, byteLength, fileName, sha256, savedPath: path });
    const { width, height } = result;
    return tool === 'bot_browser_screenshot' && !path && ['image/png', 'image/jpeg'].includes(mediaType)
        && natural(width) && width > 0 && natural(height) && height > 0
        && isDeepStrictEqual(result, { deliverableId, mediaType, byteLength, width, height });
}
export function deliverableWorkSource(ledger, sandbox, session, now) {
    const { nodeId, botId, accountId, authEpoch, context, scope } = session;
    const { threadId } = scope, grantEpoch = authEpoch.botGrant;
    const check = () => {
        const time = now(), grant = ledger.getGrantStatus(botId, accountId);
        if (!privateRecordsEnabled(session) || !scope.permissions.browser || !scope.capabilityPacks.includes('browser')
            || !context.capabilityPacks.includes('browser') || session.scope !== scope || session.context !== context
            || context.deviceId !== session.deviceId || context.registrationId !== session.registrationId
            || context.bindingId !== session.bindingId || context.leaseId !== session.leaseId
            || !context.negotiatedCaps.includes(BOT_CAP_BROWSER) || !session.workOffer?.includes(BOT_CAP_BROWSER)
            || context.nodeId !== nodeId || context.botId !== botId || context.accountId !== accountId
            || scope.nodeId !== nodeId || scope.botId !== botId || scope.accountId !== accountId || scope.threadId !== threadId
            || context.threadsSummary?.activeThreadId !== threadId || context.managedSkillSpaceId || !ledger.spaceScopeReady
            || !ledger.threads.getThread(botId, accountId, threadId) || ledger.spaces.threadScope(botId, accountId, threadId)
            || ledger.coord.erasing(botId, accountId, threadId) || ledger.isLoginSessionRevoked(session.loginSessionId, time)
            || !isDeepStrictEqual(context.authEpoch, authEpoch) || scope.botGrantEpoch !== grantEpoch
            || grant?.status !== 'enabled' || grant.grantEpoch !== grantEpoch
            || !(time < Math.min(session.loginAbsoluteExpiresAt, session.leaseExpiresAt, context.leaseExpiresAt, context.policyExpiresAt)))
            throw deny();
        return time;
    };
    const project = (d, time) => {
        const { file, tool, call, assigned, observed, at, seq, turnId, requestId } = d;
        const download = tool === 'bot_browser_download';
        if (download && !privateApprovalEnabled(session) || !natural(seq) || !seq || !natural(file.createdAt)
            || !(assigned <= file.createdAt && file.createdAt <= at && at <= observed && observed <= time)
            || !/^dlv_[\w-]{16}$/.test(file.deliverableId) || !/^[a-f0-9]{64}$/.test(file.sha256)
            || !natural(file.bytes) || !file.bytes || file.bytes > sandbox.limits.maxAttachmentBytes
            || !file.fileName?.trim() || /[\p{Cc}\p{Cs}\\/]/u.test(file.fileName))
            return;
        // One browser invocation has one immutable output. A new call is a different operation.
        const binding = { nodeId, botId, accountId, spaceId: null, threadId, hostId, grantEpoch,
            authority: 'deliverables', originalId: file.deliverableId, sessionId: threadId,
            requestId, attemptId: turnId, runId: call };
        const event = { binding, at, observedAt: observed };
        return { binding, title: `${download ? '下载' : '截图'} · ${file.fileName}`, sequence: seq, assignedAt: assigned,
            observedAt: observed, activity: [assigned, at], canonical: true, pending: false, completionScope: 'operation',
            freshness: 'current', events: [
                { ...event, id: file.deliverableId, kind: 'declared', file: { seq, index: 0, version: file.sha256 } },
                { ...event, id: call, kind: 'operation', finishedAt: at },
            ] };
    };
    return { id: 'deliverables', projection: 'current', hostId, nodeId, botId, accountId, concurrency: 2,
        page({ access, across, allows, need }, cursor) {
            const time = check();
            if (!isDeepStrictEqual(access.context, context) || access.loginSessionId !== session.loginSessionId
                || access.threadId !== threadId || access.spaceId !== null || !allows(hostId, grantEpoch)
                || checkBotWorkAccess(access, access, 'current', time) !== 'ok')
                throw deny();
            if (across)
                return { rows: [], partial: true };
            if (!['artifact', 'content', 'recap', 'status'].includes(need))
                return { rows: [] };
            const offset = Number(cursor ?? 0);
            if (!natural(offset) || offset % 100)
                throw new BotError('protocol/args-invalid');
            const page = ledger.privateRecords.workDeliveries(scope, authEpoch, offset);
            const rows = page.map(d => project(d, time)).filter((row) => !!row);
            const partial = rows.length !== page.length || !offset && ledger.privateRecords.hasDeliveryGaps(scope, authEpoch);
            return { rows, partial, ...(page.length === 100 && { nextCursor: String(offset + 100) }) };
        },
        needsInspection: (_, need) => need === 'artifact' || need === 'content',
        async inspect(binding, need, signal, row) {
            const current = () => {
                signal.throwIfAborted();
                const time = check();
                const matches = ledger.privateRecords.workDeliveries(scope, authEpoch, 0, binding.originalId);
                const projection = matches.length === 1 ? project(matches[0], time) : undefined;
                if (!projection || !isDeepStrictEqual(projection.binding, binding) || row && !isDeepStrictEqual(projection, row))
                    throw deny();
                return matches[0];
            };
            const d = current();
            if (need !== 'artifact' && need !== 'content')
                return [];
            const data = await sandbox.readVerifiedDeliverable(scope, d.file, d.tool === 'bot_browser_download').catch(() => null);
            if (!isDeepStrictEqual(current(), d))
                throw deny();
            if (!data)
                return [];
            const at = now();
            const event = { binding, at, observedAt: at, declarationId: d.file.deliverableId,
                file: { seq: d.seq, index: 0, version: d.file.sha256 } };
            const events = [{ ...event, kind: 'opened', id: `open:${d.call}` }];
            // Only a complete, strictly decoded text version can fit the 512-character work fact.
            if (need === 'content' && textTypes.has(d.file.mimeType) && data.length <= 512 * 4 + 3) {
                try {
                    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
                    if (text.trim() && !/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\r\n\t]/g, ''))) {
                        events.push({ ...event, id: `body:${d.call}`, kind: 'content', complete: true, text });
                    }
                }
                catch { /* A readable file can still lack a valid UTF-8 body. */ }
            }
            return events;
        },
    };
}
