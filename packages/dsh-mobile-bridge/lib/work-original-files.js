import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BridgeError, DEFAULT_LIMITS, isOriginalFileName, parseDshOriginalFilesArgs, parseDshOriginalFilesReply, platformCanonicalJson } from '@dsh-mobile/protocol';
import { configOwnerKey, configRpcId } from "./dispatch-config.js";
import { personalFile } from "./personal-files.js";
import { sha256Hex } from "./platform-http.js";
import { snapshotTaskSession, traceTaskInput } from "./task-host-trace.js";
function requireAccess(ok) {
    if (!ok)
        throw new BridgeError('permission/denied');
}
function requireComplete(ok) {
    if (!ok)
        throw new BridgeError('file/conflict');
}
// Only the complete, dispatched user instruction can opt in. Names are never accepted as read coordinates.
function permittedNames(text, purpose) {
    const match = /^(?:(?:请)?(?:生成|制作|导出|整理)[\p{L}\p{N}_-]{1,64}。)?允许核验本次交付的「([^「」]+)」(?:和「([^「」]+)」)?用于(查重|检查记录核对|提取结论|查重和提取结论)。?$/u.exec(text);
    requireAccess(match && !/(?:引用|转述|示例|例句|样例|拒绝|不允许|禁止|不要|不能|取消|撤销)/u.test(text));
    const names = match[2] ? [match[1], match[2]] : [match[1]];
    requireAccess(names.every(isOriginalFileName) && names.filter(n => /\.csv$/iu.test(n)).length === 1);
    const grants = match[3].split('和');
    requireAccess((names.length === 2) === grants.includes('提取结论') && (purpose === 'list'
        || purpose === 'duplicates' && grants.includes('查重') || purpose === 'records' && grants.includes('检查记录核对')
        || purpose === 'conclusion' && grants.includes('提取结论')));
    return names;
}
function originalManifest(events, inherited, rpcId, args, root) {
    const trace = traceTaskInput(events, rpcId, args.instructionDigest, inherited);
    requireAccess(trace.status === 'completed' && trace.sourceSeq !== undefined && trace.turnId && trace.messageId
        && trace.insertSeq !== undefined && sha256Hex(platformCanonicalJson([rpcId, trace.messageId, trace.insertSeq])) === args.runId);
    const turn = Number(trace.turnId), start = events.findIndex(e => e.type === 'turn/start' && e.data.turn === turn);
    const window = events.slice(start + 1, trace.sourceSeq);
    const users = window.filter(e => e.type === 'user/message');
    requireAccess(start >= inherited && users.length === 1 && users[0].data.id === trace.messageId
        && !events.slice(trace.sourceSeq + 1).some(e => e.type === 'turn/start' || e.type === 'deliverables/presented'
            || e.type === 'session/migration' || e.type === 'agent/inbox/spliced'));
    // traceTaskInput checked the single text part against the dispatch digest and the inbox claim.
    const names = permittedNames(users[0].data.content[0].text, args.purpose);
    const declarations = window.filter(e => e.type === 'deliverables/presented');
    const callIds = new Set();
    const manifest = declarations.flatMap(({ seq, data }) => {
        requireAccess(seq > users[0].seq && data.turn === turn && typeof data.callId === 'string' && data.callId
            && !callIds.has(data.callId) && Array.isArray(data.files) && data.files.length && data.files.length <= names.length);
        callIds.add(data.callId);
        return data.files.map((file, index) => {
            const name = names.find(n => join(root, n) === file?.path);
            requireAccess(name && (file.description === undefined || typeof file.description === 'string'));
            if (args.purpose === 'records')
                requireComplete(!file.description);
            return { seq, index, name };
        });
    });
    requireAccess(manifest.length === names.length && new Set(manifest.map(f => f.name)).size === names.length);
    return manifest;
}
// Strict CSV: quoted fields can contain commas, doubled quotes and newlines. Never count a partial row.
function orders(text) {
    const seen = new Set();
    let width = 0, key = -1, rows = 0, duplicates = 0;
    let i = 0;
    while (i < text.length) {
        const row = [];
        while (true) {
            let field = '';
            if (text[i] === '"') {
                i++;
                while (true) {
                    const end = text.indexOf('"', i);
                    requireComplete(end !== -1);
                    field += text.slice(i, end);
                    i = end + 1;
                    if (text[i] !== '"')
                        break;
                    field += '"';
                    i++;
                }
            }
            else {
                const start = i;
                while (i < text.length && !/[",\r\n]/u.test(text[i]))
                    i++;
                field = text.slice(start, i);
            }
            row.push(field);
            if (text[i] !== ',')
                break;
            i++;
        }
        if (text[i] === '\r') {
            i++;
            requireComplete(text[i] === '\n');
        }
        if (i < text.length)
            requireComplete(text[i++] === '\n');
        if (!width) {
            const headers = row.map(v => v.trim().toLowerCase());
            const keys = headers.filter(h => /^(?:订单号|订单编号|订单id|order[ _-]?(?:id|no|number))$/u.test(h));
            requireComplete(headers.every(Boolean) && new Set(headers).size === headers.length && keys.length === 1);
            width = headers.length;
            key = headers.indexOf(keys[0]);
        }
        else {
            requireComplete(row.length === width && /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,127}$/u.test(row[key]));
            rows++;
            if (seen.has(row[key]))
                duplicates++;
            seen.add(row[key]);
        }
    }
    requireComplete(rows > 0);
    return { kind: 'duplicates', rows, duplicates };
}
function conclusion(text) {
    const lines = text.split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
    const candidates = lines.filter(s => /^(?:#{1,6}\s*)?(?:报告)?结论\s*[:：]/u.test(s));
    requireComplete(candidates.length === 1 && candidates[0] === lines.at(-1) && !/```|~~~/u.test(text));
    const value = candidates[0].slice(candidates[0].search(/[:：]/u) + 1).trim();
    requireComplete(value && value.length <= 512 && !/^(?:待定|暂无|未知|未完成|待补充|无结论)[。.]?$/u.test(value));
    return { kind: 'conclusion', digest: sha256Hex(value) };
}
/** No generic file RPC. Check the original authenticated send and its complete, flushed turn before any file I/O. */
export async function inspectOriginalFiles(scope, raw, service, deps, files, authorizeRead) {
    const args = parseDshOriginalFilesArgs(raw);
    if (!args)
        throw new BridgeError('protocol/args-invalid');
    const { schemaVersion, dispatchId, attemptId, sendRequestId, sessionId, purpose } = args;
    const lease = scope.configLease;
    requireAccess(scope.workDetailClient && scope.configScope && !scope.taskLease && !scope.knowledgeScope
        && lease?.payload.route === 'ordinary' && lease.payload.allowedMethods.length === 1
        && lease.payload.allowedMethods[0] === 'dispatch/inspect' && scope.hostId === lease.payload.hostId
        && scope.accountId === lease.payload.accountId && scope.nodeId === lease.payload.nodeId
        && scope.grantEpoch === lease.payload.botHostGrantEpoch);
    const owner = configOwnerKey(scope, lease);
    const authorize = () => {
        scope.authorize();
        deps.authorize();
        requireAccess(authorizeRead?.(sessionId) === true);
    };
    authorize();
    const agent = deps.agent(sessionId);
    requireAccess(agent);
    const session = agent.session;
    const proof = await service.inspect(scope, { schemaVersion, dispatchId, attemptId, sendRequestId, sessionId }, deps);
    authorize();
    requireAccess(proof.delivery === 'accepted' && proof.sessionId === sessionId && proof.runId === args.runId
        && proof.revision === args.revision && proof.executionEnded && proof.turnOutcome === 'completed'
        && proof.verification === 'matched' && proof.sessionBusy === false && proof.files?.length);
    const events = snapshotTaskSession(session, sessionId);
    const environment = deps.workspaces.localSessionEnvironment(sessionId, session);
    requireAccess(events && environment?.path && environment.workspaceId);
    const check = () => {
        authorize();
        requireAccess(deps.agent(sessionId) === agent && agent.session === session && session.seq === events.length && agent.status === 'idle'
            && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length && !deps.pending(sessionId)
            && deps.workspaces.workspaceIdFor(sessionId) === environment.workspaceId
            && service.verifyWatchTarget(owner, dispatchId, attemptId, sendRequestId, sessionId, deps));
    };
    check();
    const manifest = originalManifest(events, session.inheritedEventCount ?? 0, configRpcId(owner, 'ordinary', sendRequestId), args, environment.path);
    requireAccess(isDeepStrictEqual(proof.files, manifest));
    const scopeKey = `original:${owner}`;
    const access = { deviceId: scope.nodeId, bindingId: owner, requireWorkspace: true,
        authorize(id) { requireAccess(id === sessionId); check(); } };
    const capture = async () => ({ path: environment.path, check });
    const verified = [];
    let result = { kind: 'list' };
    for (const { seq, index, name } of manifest) {
        const coordinates = { sessionId, target: { seq, index } };
        const entry = await files.declaredTarget(access, coordinates);
        check();
        requireAccess(entry.declaredPath === join(environment.path, name) && entry.path === entry.declaredPath && entry.inWorkspace === true);
        requireComplete(entry.info?.type === 'file' && entry.info.size && entry.info.size <= DEFAULT_LIMITS.fileReadChunkBytes);
        // Reuse the workbench's physical-file pin, including its descriptor comparison and link defenses.
        const stat = await personalFile(files, access, scopeKey, { t: 'req', id: dispatchId, method: 'file/stat', args: coordinates }, capture);
        check();
        requireComplete(stat && 'name' in stat && stat.name === name && stat.kind === 'text' && stat.bytes > 0
            && stat.bytes <= DEFAULT_LIMITS.fileReadChunkBytes);
        const value = await personalFile(files, access, scopeKey, { t: 'req', id: dispatchId, method: 'file/read',
            args: { ...coordinates, expectedVersion: stat.version, purpose: 'preview', offset: 0, length: stat.bytes } }, capture);
        check();
        requireComplete(value && 'data' in value && value.eof && value.bytes === stat.bytes && value.version === stat.version);
        const bytes = Buffer.from(value.data, 'base64');
        requireComplete(bytes.length === stat.bytes);
        verified.push({ seq, index, name, bytes: bytes.length, version: sha256Hex(stat.version), sha256: sha256Hex(bytes) });
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }
        catch {
            throw new BridgeError('file/conflict');
        }
        requireComplete(text.trim() && !/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\r\n\t]/gu, '')));
        if (/\.csv$/iu.test(name)) {
            if (purpose === 'duplicates')
                result = orders(text);
            if (purpose === 'records') {
                requireComplete(manifest.length === 1 && !/检查|查重|测试|校验|检测|报告|check|test|report/iu.test(text));
                orders(text);
                result = { kind: 'records', scope: 'presented', count: 0 };
            }
        }
        else if (purpose === 'conclusion')
            result = conclusion(text);
    }
    if (verified.length === 2) {
        const first = verified[0];
        const stat = await personalFile(files, access, scopeKey, { t: 'req', id: dispatchId, method: 'file/stat',
            args: { sessionId, target: { seq: first.seq, index: first.index } } }, capture);
        requireComplete(stat && 'version' in stat && sha256Hex(stat.version) === first.version);
    }
    check();
    const reply = parseDshOriginalFilesReply({ request: args, files: verified, result });
    requireComplete(reply);
    return reply;
}
