import { win32 } from 'node:path';
import { BridgeError, isPersonalOperationId, isPersonalResourceId, parsePersonalRpc, parsePersonalScope, personalHash, platformCanonicalJson, TERMINAL_METHODS, } from '@dsh-mobile/protocol';
import { FILE_METHODS, personalFile } from "./personal-files.js";
import { PENDING_METHODS, pendingCaps, personalPending } from "./personal-pending.js";
import { captureWrite, deny, hostSessions, projectAssistant, projectEvent, projectRecord, projectSnapshot, workspaceProof } from "./personal-session.js";
const BASIC_METHODS = ['session/list/page', 'session/history', 'session/send', 'session/create',
    'session/subscribe', 'session/unsubscribe'];
export const WORKBENCH_CAPS = [...BASIC_METHODS, ...FILE_METHODS, ...PENDING_METHODS, ...TERMINAL_METHODS];
export function workbenchCaps(deps) {
    const caps = BASIC_METHODS.filter(method => {
        if (method === 'session/history')
            return typeof deps.controller.events === 'function';
        if (method === 'session/send')
            return typeof deps.controller.prompt === 'function';
        if (method === 'session/create')
            return typeof deps.controller.create === 'function' && typeof hostSessions(deps)?.flush === 'function';
        if (method === 'session/list/page')
            return typeof deps.controller.list === 'function';
        return typeof deps.controller.follow === 'function';
    });
    if (deps.files?.available && caps.includes('session/history'))
        caps.push(...FILE_METHODS);
    if (deps.terminal?.available)
        caps.push(...TERMINAL_METHODS);
    return [...caps, ...pendingCaps(deps)];
}
const opaque = (id) => isPersonalResourceId(id) && !win32.isAbsolute(id);
function checkSession(deps, domain, id, grant) {
    domain.recheckSession(id, grant.history);
    if ((grant.workspaceId !== null && !opaque(grant.workspaceId)) || deps.workspaces.archivedSessionIds().includes(id)
        || (deps.workspaces.workspaceIdFor(id) ?? null) !== grant.workspaceId)
        deny();
}
function summary({ sessionId, title, workspaceId, running, updatedAt }) {
    return { sessionId, ...(title === undefined ? {} : { title }), ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(running === undefined ? {} : { running }), ...(updatedAt === undefined ? {} : { updatedAt }) };
}
/** Only for use on the local owner's management surface. Never expose this unscoped directory to a phone. */
export async function workbenchCatalog(deps) {
    const domain = await deps.domain();
    const sessions = [];
    const rows = await deps.sessions.listVisible({ key: 'personal-owner', authorizationRevision: 0, includeBlank: true,
        authorize: () => domain.recheck(), canRead: opaque });
    for (const { sessionId, title, workspaceId } of rows) {
        if (workspaceId !== undefined && !opaque(workspaceId))
            continue;
        domain.recheck();
        try {
            await domain.checkSession(sessionId);
        }
        catch {
            continue;
        }
        const write = await captureWrite(deps, sessionId).catch(() => undefined);
        const canReadFiles = !!workspaceId && !!deps.files?.available && (!!write
            || !!await deps.workspaces.captureSessionEnvironment(sessionId).catch(() => undefined));
        const caps = pendingCaps(deps);
        sessions.push({ sessionId, title, workspaceId, canSend: !!write, permission: write?.proof.permission, canReadFiles,
            canApprove: !!write && caps.includes('approval/respond'), canAnswer: !!write && caps.includes('question/respond') });
    }
    const workspaces = !deps.workspaces.available ? [] : deps.workspaces.list([]).items.flatMap(({ workspaceId, title }) => {
        if (!opaque(workspaceId))
            return [];
        try {
            return [{ workspaceId, title, permission: workspaceProof(deps, workspaceId).permission }];
        }
        catch {
            return [];
        }
    });
    domain.recheck();
    return { sessions, workspaces };
}
async function bind(deps, input, recheck) {
    const scope = parsePersonalScope(input, 'workbench');
    if (!scope || scope.rules.some(rule => !opaque(rule.id)))
        deny();
    recheck();
    const domain = await deps.domain();
    const checkPeer = () => {
        recheck();
        if (scope.validUntil !== undefined && scope.validUntil <= Date.now())
            deny();
    };
    const authorize = () => { checkPeer(); domain.recheck(); };
    authorize();
    const grants = new Map();
    const workspaces = new Map();
    const ids = new Set(scope.rules.filter(rule => rule.type === 'session').map(rule => rule.id));
    const visible = await deps.sessions.listVisible({ key: 'personal', authorizationRevision: 0, includeBlank: true, authorize, canRead: id => ids.has(id) });
    if (visible.length !== ids.size)
        deny();
    for (const { id, type, actions } of scope.rules) {
        if (type === 'workspace') {
            workspaces.set(id, workspaceProof(deps, id));
            continue;
        }
        if (type !== 'session' || !visible.some(row => row.sessionId === id))
            deny();
        const history = await domain.checkSession(id);
        authorize();
        const kinds = ['approval', 'question'].filter(kind => actions.includes(`pending.${kind}`));
        const send = actions.includes('session.send');
        const proof = send || kinds.length ? (await captureWrite(deps, id)).proof : undefined;
        const workspaceId = deps.workspaces.workspaceIdFor(id) ?? null;
        const fileRoot = actions.includes('file.read') ? proof?.environment ?? (await deps.workspaces.captureSessionEnvironment(id)).identity : undefined;
        if (fileRoot && !workspaceId)
            deny();
        const grant = { history, workspaceId, ...(send ? { write: proof } : {}), ...(fileRoot ? { fileRoot } : {}),
            ...(kinds.length && proof ? { pending: { kinds, proof } } : {}) };
        grants.set(id, grant);
    }
    authorize();
    for (const [id, grant] of grants)
        checkSession(deps, domain, id, grant);
    const witness = platformCanonicalJson({ v: 1, domain: domain.digest, scopeHash: personalHash(scope),
        sessions: [...grants], workspaces: [...workspaces] });
    return { witness, grants, workspaces, authorize, checkPeer, domain };
}
export async function prepareWorkbench(deps, scope) {
    return (await bind(deps, scope, () => { })).witness;
}
export async function createWorkbench(deps, peer) {
    const { bindingId, grantRev, connectionId } = peer;
    const caps = new Set(workbenchCaps(deps).filter(cap => peer.caps.includes(cap)));
    const files = FILE_METHODS.every(cap => caps.has(cap)) ? deps.files : undefined;
    const terminal = TERMINAL_METHODS.every(cap => caps.has(cap)) ? deps.terminal : undefined;
    const fileKey = JSON.stringify(['personal', bindingId, grantRev, connectionId]);
    const terminalKey = JSON.stringify(['personal-terminal', bindingId, grantRev, connectionId]);
    let closed = false;
    const { witness, grants, workspaces, authorize, checkPeer, domain } = await bind(deps, peer.scope, () => {
        if (closed)
            deny();
        peer.recheck();
    });
    if (peer.witness !== witness)
        deny();
    function workspace(id) {
        authorize();
        const expected = workspaces.get(id);
        if (!expected)
            deny();
        const current = workspaceProof(deps, id);
        if (current.environment !== expected.environment || current.permission !== expected.permission)
            deny();
        return expected;
    }
    async function creation(operationId, workspaceId, sessionId) {
        const expected = workspace(workspaceId);
        if (grants.has(sessionId) || !opaque(sessionId))
            deny();
        const history = await domain.checkSession(sessionId);
        authorize();
        const { proof, check } = await captureWrite(deps, sessionId);
        if (proof.environment !== expected.environment || proof.permission !== expected.permission)
            deny();
        const grant = { history, workspaceId, write: proof, operationId };
        const current = () => { workspace(workspaceId); checkSession(deps, domain, sessionId, grant); check(); };
        current();
        const resultWitness = personalHash({ domain: domain.digest, bindingId, grantRev, sessionId, grant });
        return { grant, resultWitness, current };
    }
    for (const record of peer.created?.() ?? []) {
        const entry = await creation(record.operationId, record.resourceId, record.resultId);
        if (entry.resultWitness !== record.resultWitness)
            deny();
        entry.current();
        grants.set(record.resultId, entry.grant);
    }
    authorize();
    async function create(workspaceId, operationId) {
        if (!peer.commitCreated || !peer.created)
            throw new BridgeError('capability/unavailable');
        const check = () => workspace(workspaceId);
        check();
        const before = await deps.controller.list({}, AbortSignal.timeout(5000));
        check();
        const existing = new Set(before.items.map(item => item.sessionId));
        const { sessionId } = await deps.sessions.create({ workspaceId }, false, check);
        const store = hostSessions(deps);
        const session = store.get(sessionId);
        if (!opaque(sessionId) || existing.has(sessionId) || !session || session.id !== sessionId
            || deps.workspaces.localSessionEnvironment(sessionId, session)?.identity !== check().environment)
            deny();
        // RC1 can acknowledge create before the JSONL file exists. Never grant access to a memory-only result.
        if (!await store.flush(session) || store.get(sessionId) !== session)
            throw new BridgeError('operation/unknown');
        const { current, resultWitness, grant } = await creation(operationId, workspaceId, sessionId);
        current();
        peer.commitCreated(operationId, sessionId, resultWitness);
        current();
        if (!peer.created().some(row => row.operationId === operationId && row.resourceId === workspaceId
            && row.resultId === sessionId && row.resultWitness === resultWitness))
            throw new BridgeError('operation/unknown');
        current();
        grants.set(sessionId, grant);
        return { sessionId, workspaceId };
    }
    function read(id) {
        checkPeer();
        const grant = grants.get(id);
        if (!grant)
            deny();
        checkSession(deps, domain, id, grant);
        return grant;
    }
    function fileScope(id) {
        if (!files || !files.available || deps.files !== files)
            throw new BridgeError('capability/unavailable');
        const expected = read(id).fileRoot;
        if (!expected)
            deny();
        return expected;
    }
    async function fileEnvironment(id) {
        const expected = fileScope(id);
        const environment = await deps.workspaces.captureSessionEnvironment(id);
        const check = () => {
            if (fileScope(id) !== environment.identity || expected !== environment.identity || !environment.workspaceId
                || !deps.workspaces.environmentCurrent(id, environment))
                deny();
        };
        check();
        return { path: environment.path, check };
    }
    async function write(id, kind) {
        const grant = read(id);
        const expected = kind ? (grant.pending?.kinds.includes(kind) ? grant.pending.proof : undefined) : grant.write;
        if (!expected)
            deny();
        const current = await captureWrite(deps, id);
        if (current.proof.environment !== expected.environment || current.proof.permission !== expected.permission)
            deny();
        const check = () => { read(id); current.check(); };
        check();
        return check;
    }
    const subscriptions = new Map();
    const pending = personalPending(deps, peer, caps, id => read(id).pending, id => deps.sessions.activeSubscriptionIds().filter(subId => subscriptions.get(subId)?.sessionId === id));
    const pendingEvents = ['approval/request', 'user-questions/request'];
    function pendingOnHost(sessionId) {
        try {
            const gateway = deps.ctx.get('typertGateway');
            return gateway?.getPendingRemoteEvents().some(row => row.agentId === sessionId && pendingEvents.includes(row.event));
        }
        catch {
            return undefined;
        }
    }
    function updatePending(sessionId) {
        for (const [subId, sub] of subscriptions) {
            if (sub.sessionId !== sessionId)
                continue;
            if (!deps.sessions.activeSubscriptionIds().includes(subId)) {
                subscriptions.delete(subId);
                continue;
            }
            try {
                const pending = pendingOnHost(sessionId);
                if (pending === undefined || pending === sub.pending)
                    continue;
                read(sessionId);
                peer.emit({ t: 'pending_on_host', subId, sessionId, pending });
                sub.pending = pending;
            }
            catch {
                subscriptions.delete(subId);
            }
        }
    }
    // Observe the host's own waterfall without answering or retaining the request body or owner credentials.
    const disposers = [];
    if (caps.has('session/subscribe') && typeof deps.ctx.on === 'function') {
        for (const event of pendingEvents) {
            const dispose = deps.ctx.on(event, (request, next) => {
                const id = request?.agent?.id;
                if (!id || !grants.has(id) || closed)
                    return next();
                const result = next();
                setImmediate(updatePending, id);
                return Promise.resolve(result).finally(() => setImmediate(updatePending, id));
            }, { prepend: true });
            if (typeof dispose === 'function')
                disposers.push(() => dispose());
        }
    }
    const sink = { id: connectionId, send(frame) {
            if (frame.t !== 'event' && frame.t !== 'assistant' && frame.t !== 'sub_end')
                return false;
            const { subId, t } = frame;
            const sub = subscriptions.get(subId);
            if (!sub)
                return false;
            const { sessionId } = sub;
            try {
                read(sessionId);
                if (frame.t === 'sub_end') {
                    subscriptions.delete(subId);
                    peer.emit({ t, subId, reason: frame.reason });
                }
                else if (frame.sessionId !== sessionId)
                    deny();
                else if (frame.t === 'event' && (!Number.isSafeInteger(frame.seq) || frame.seq < 0)) {
                    subscriptions.delete(subId);
                    peer.emit({ t: 'sub_end', subId, reason: 'resync-required' });
                    return false;
                }
                else if (frame.t === 'event')
                    peer.emit({ t, subId, sessionId, seq: frame.seq, event: projectEvent(frame.event),
                        ...(frame.truncated ? { truncated: true } : {}) });
                else
                    peer.emit({ t, subId, sessionId, frame: projectAssistant(frame.frame) });
                return true;
            }
            catch {
                subscriptions.delete(subId);
                return false;
            }
        } };
    async function request(input, hostRequestId) {
        authorize();
        const req = parsePersonalRpc(input, 'workbench');
        if (!req)
            throw new BridgeError('protocol/args-invalid');
        if (!caps.has(req.method))
            throw new BridgeError('capability/unavailable');
        switch (req.method) {
            case 'session/list/page': {
                const page = await deps.sessions.listPage(req.args, {
                    key: JSON.stringify(['personal', bindingId, connectionId]), authorizationRevision: `${grantRev}:${grants.size}`,
                    connectionId, authorize, includeBlank: true,
                    canRead(id) { return grants.has(id) && !!read(id); },
                });
                const items = page.items.map(summary);
                const checks = new Map();
                const fileChecks = new Map();
                for (const { sessionId } of items) {
                    if (files && read(sessionId).fileRoot) {
                        const root = await fileEnvironment(sessionId).catch(() => undefined);
                        if (root)
                            fileChecks.set(sessionId, root.check);
                    }
                    const grant = read(sessionId);
                    if (!grant.write && !grant.pending)
                        continue;
                    const check = await write(sessionId, grant.write ? undefined : grant.pending?.kinds[0]).catch(() => undefined);
                    if (check)
                        checks.set(sessionId, check);
                }
                const actionsBySession = Object.fromEntries(items.map(({ sessionId }) => {
                    const grant = read(sessionId);
                    const check = checks.get(sessionId);
                    const actions = ['session.read'];
                    if (check) {
                        try {
                            check();
                            if (grant.write && caps.has('session/send'))
                                actions.push('session.send');
                            for (const kind of grant.pending?.kinds ?? []) {
                                if (pending && caps.has(`${kind}/respond`) && pendingCaps(deps).includes(`${kind}/respond`))
                                    actions.push(`pending.${kind}`);
                            }
                        }
                        catch { /* Historical access can survive a policy change. */ }
                    }
                    const file = fileChecks.get(sessionId);
                    if (file) {
                        try {
                            file();
                            actions.push('file.read');
                        }
                        catch { /* The file service or workspace changed. */ }
                    }
                    return [sessionId, actions];
                }));
                authorize();
                return { ...page, items, actionsBySession };
            }
            case 'session/history': {
                const { sessionId, throughSeq, ...options } = req.args;
                read(sessionId);
                const page = await deps.sessions.page({ sessionId, ...options,
                    ...(throughSeq === Number.MAX_SAFE_INTEGER && options.beforeSeq === undefined ? {} : { throughSeq }) });
                read(sessionId);
                return { records: page.records.map(projectRecord), hasMore: page.hasMore };
            }
            case 'session/subscribe': {
                const { sessionId } = req.args;
                read(sessionId);
                if (typeof deps.controller.follow !== 'function')
                    throw new BridgeError('capability/unavailable');
                const value = await deps.sessions.subscribe(sink, req.args, checkPeer, opening => projectSnapshot(sessionId, opening, pendingOnHost(sessionId)));
                try {
                    read(sessionId);
                    subscriptions.set(value.subId, { sessionId, pending: value.snapshot.projections.pendingOnHost });
                    return value;
                }
                catch (error) {
                    deps.sessions.retireSession(connectionId, sessionId);
                    throw error;
                }
            }
            case 'session/unsubscribe': {
                if (!subscriptions.has(req.args.subId))
                    throw new BridgeError('protocol/args-invalid');
                return deps.sessions.unsubscribe(connectionId, req.args.subId);
            }
            case 'session/create': return create(req.args.workspaceId, req.operationId);
            case 'pending/list':
            case 'approval/respond':
            case 'question/respond': {
                if (!pending)
                    throw new BridgeError('capability/unavailable');
                if (req.method !== 'pending/list')
                    return pending.respond(req);
                const result = pending.list();
                authorize();
                return result;
            }
            case 'file/list':
            case 'file/stat':
            case 'file/read':
            case 'file/read/abort': {
                if (!files)
                    throw new BridgeError('capability/unavailable');
                const { sessionId } = req.args;
                const scope = { deviceId: bindingId, bindingId, requireWorkspace: true, authorize: (id) => {
                        if (id !== sessionId)
                            deny();
                        fileScope(id);
                    } };
                return personalFile(files, scope, fileKey, req, () => fileEnvironment(sessionId));
            }
            case 'session/send': {
                if (!isPersonalOperationId(hostRequestId) || hostRequestId === req.operationId)
                    deny();
                const check = await write(req.args.sessionId);
                await deps.sessions.prompt({ ...req.args, requestId: hostRequestId }, check);
                check();
                return { accepted: true };
            }
            case 'terminal/list':
            case 'terminal/environment':
            case 'terminal/shells':
            case 'terminal/create':
            case 'terminal/rename':
            case 'terminal/close':
            case 'terminal/hand-back':
            case 'terminal/attach':
            case 'terminal/detach':
            case 'terminal/input':
            case 'terminal/resize': {
                if (!terminal || !terminal.available || deps.terminal !== terminal) {
                    throw new BridgeError('capability/unavailable');
                }
                const checkConnection = () => {
                    authorize();
                    if (closed || !terminal.available || deps.terminal !== terminal)
                        throw new BridgeError('capability/unavailable');
                };
                if (req.method === 'terminal/detach')
                    return terminal.detach(terminalKey, req.args, checkConnection);
                if (req.method === 'terminal/input')
                    return terminal.input(terminalKey, req.args, checkConnection);
                if (req.method === 'terminal/resize')
                    return terminal.resize(terminalKey, req.args, checkConnection);
                const sessionId = req.args.sessionId;
                const checkSessionAccess = () => {
                    checkConnection();
                    read(sessionId);
                };
                checkSessionAccess();
                switch (req.method) {
                    case 'terminal/list':
                        return await terminal.list(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/environment':
                        return await terminal.environment(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/shells':
                        return await terminal.shells(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/create':
                        return await terminal.create(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/rename':
                        return await terminal.rename(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/close':
                        return await terminal.close(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/hand-back':
                        return await terminal.handBack(terminalKey, req.args, checkSessionAccess);
                    case 'terminal/attach':
                        return await terminal.attach(terminalKey, req.args, checkSessionAccess, frame => {
                            if (closed)
                                return false;
                            try {
                                checkSessionAccess();
                                peer.emit(frame);
                                return true;
                            }
                            catch {
                                return false;
                            }
                        });
                }
            }
            default: throw new BridgeError('capability/unavailable');
        }
    }
    async function checkOperation(operation, request, confirmDecision) {
        authorize();
        if (!('method' in operation))
            return;
        if (!operation.resourceId)
            deny();
        if (operation.method === 'approval/respond' || operation.method === 'question/respond') {
            if (operation.resultId)
                deny();
            const current = await write(operation.resourceId, operation.method === 'approval/respond' ? 'approval' : 'question');
            current();
            if (request) {
                const req = parsePersonalRpc(request, 'workbench');
                if (!pending || !req || req.method !== operation.method || req.operationId !== operation.operationId
                    || req.args.sessionId !== operation.resourceId || operation.status !== 'intent')
                    deny();
                pending.check(req);
            }
            else if (confirmDecision && operation.status === 'accepted' && pending) {
                await pending.reconcile(operation.operationId, operation.resourceId, operation.method, digest => {
                    current();
                    confirmDecision(digest);
                });
                current();
            }
        }
        else if (operation.method === 'session/create') {
            workspace(operation.resourceId);
            if (operation.status !== 'completed' && !operation.resultId)
                return;
            if (!operation.resultId || operation.status !== 'completed')
                deny();
            const grant = read(operation.resultId);
            if (grant.workspaceId !== operation.resourceId || grant.operationId !== operation.operationId)
                deny();
            (await write(operation.resultId))();
            workspace(operation.resourceId);
        }
        else if (operation.method === 'session/send' && !operation.resultId)
            (await write(operation.resourceId))();
        else
            deny();
    }
    function close() {
        closed = true;
        subscriptions.clear();
        pending?.close();
        files?.releaseConnection(fileKey);
        terminal?.revokeConnection(terminalKey);
        deps.sessions.closeConnection(connectionId);
        for (const dispose of disposers.splice(0))
            dispose();
    }
    return { request, checkOperation, close };
}
