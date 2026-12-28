function fail(code) { throw Object.assign(new Error(code), { code }); }
async function receipt(store, peer, service, operation, lookup = false) {
    const { operationId } = operation;
    if ('method' in operation) {
        const decision = operation.method === 'approval/respond' || operation.method === 'question/respond';
        const confirm = lookup && decision && operation.status === 'accepted' ? (digest) => {
            peer.recheck();
            store.confirmDecision(peer.bindingId, peer.grantRev, operationId, digest);
        } : undefined;
        await service.checkOperation(operation, undefined, confirm);
    }
    peer.recheck();
    return store.lookup(peer.bindingId, peer.grantRev, operationId);
}
/** The only automatic path after a dispatch boundary is a lookup. No retries here or in the adapters. */
export async function dispatchPersonal(store, peer, service, req) {
    const { bindingId, grantRev } = peer;
    if (req.method === 'personal/operation/get') {
        return receipt(store, peer, service, store.lookup(bindingId, grantRev, req.args.operationId), true);
    }
    if (!req.operationId)
        return service.request(req);
    if (req.method === 'personal/device/unbind') {
        if (req.args.expectedRev !== grantRev)
            fail('operation/conflict');
        const intent = store.begin(bindingId, grantRev, req, bindingId);
        if (!intent.fresh)
            fail('operation/unknown');
        try {
            peer.recheck();
        }
        catch (cause) {
            store.mark(bindingId, grantRev, req.operationId, 'not_dispatched');
            throw cause;
        }
        store.mark(bindingId, grantRev, req.operationId, 'dispatching');
        store.revoke(bindingId, grantRev);
        return { state: 'revoked' };
    }
    const resource = 'sessionId' in req.args ? req.args.sessionId : 'workspaceId' in req.args ? req.args.workspaceId
        : 'threadId' in req.args && req.args.threadId ? req.args.threadId : peer.scope.rules.find(r => r.type === 'bot')?.id;
    if (!resource)
        fail('permission/denied');
    const { fresh, operation, hostRequestId } = store.begin(bindingId, grantRev, req, resource);
    if (!fresh)
        return receipt(store, peer, service, operation);
    const mark = (status, result) => store.mark(bindingId, grantRev, req.operationId, status, result);
    try {
        await service.checkOperation(operation, req);
        peer.recheck();
    }
    catch (cause) {
        mark('not_dispatched');
        throw cause;
    }
    mark('dispatching');
    try {
        const value = await service.request(req, hostRequestId);
        const ack = value;
        switch (req.method) {
            case 'session/send':
                if (ack?.accepted !== true)
                    fail('operation/unknown');
                mark('accepted');
                break;
            case 'session/create': {
                // The adapter must atomically commit the result and its physical witness before publication.
                const saved = store.lookup(bindingId, grantRev, req.operationId);
                if (saved.status !== 'completed' || !saved.resultId || saved.resultId !== ack?.sessionId)
                    fail('operation/unknown');
                break;
            }
            case 'approval/respond':
            case 'question/respond':
                if (ack?.submitted !== true)
                    fail('operation/unknown');
                mark(ack.settleState === 'settled' ? 'completed' : 'accepted');
                break;
            case 'bot/turn/send':
                if (ack?.status !== 'started' || typeof ack.turnId !== 'string')
                    fail('operation/unknown');
                mark('running', ack.turnId);
                break;
            case 'bot/thread/create': {
                const thread = ack?.thread;
                if (!thread?.threadId)
                    fail('operation/unknown');
                mark('completed', thread.threadId);
                break;
            }
            case 'bot/model/set':
                if (ack?.model !== req.args.model)
                    fail('operation/unknown');
                mark('completed');
                break;
        }
        return value;
    }
    catch {
        // A lost response does not prove that the operation was rejected.
        if (store.lookup(bindingId, grantRev, req.operationId).status === 'dispatching')
            mark('unknown');
        fail('operation/unknown');
    }
}
