import { randomUUID } from 'node:crypto';
import { parsePersonalRequest, parsePersonalView } from '@dsh-mobile/protocol';
const panels = new Map();
const key = (scope, bot) => JSON.stringify([scope, bot]);
// Only node observations populate this cache. The node owns revision checks and execution.
export function exchangePanel(scope, bot, session, value, ack) {
    const slots = panels.get(key(scope, bot));
    const view = parsePersonalView(value);
    if (!slots || !view || view.sessionId !== session || JSON.parse(scope)[2] !== view.hostId)
        return;
    const now = performance.now();
    for (const [id, slot] of slots)
        if (slot.expires <= now)
            slots.delete(id);
    const old = slots.get(session);
    if (old && old.view.revision > view.revision)
        return;
    if (!old && slots.size >= 32)
        return;
    const next = { view, expires: now + 15_000 };
    if (old?.pending && old.pending.id !== ack && old.pending.request.revision === view.revision)
        next.pending = old.pending;
    slots.set(session, next);
    return next.pending;
}
export function registerPanel(registry, scope, bot, authorized) {
    const id = key(scope, bot);
    const slots = new Map();
    const dispose = registry.register({ path: '/api/cetus/queue', methods: ['POST'], requestBody: 'buffered', async fetch(req) {
            const deny = () => new Response(null, { status: 403 });
            if (req.headers.get('content-type') !== 'application/json' || req.headers.get('x-cetus-panel') !== '1')
                return deny();
            const raw = await req.json().catch(() => null);
            if (!authorized() || panels.get(id) !== slots)
                return deny();
            if (raw?.action === 'sessions' && Object.keys(raw).length === 1) {
                const sessions = [...slots.values()].filter(s => s.expires > performance.now()).map(s => ({
                    hostId: s.view.hostId, sessionId: s.view.sessionId, count: s.view.items.length,
                }));
                return Response.json({ sessions }, { headers: { 'cache-control': 'no-store' } });
            }
            const request = parsePersonalRequest(raw);
            if (!request)
                return deny();
            const slot = slots.get(request.sessionId);
            if (!slot || slot.expires <= performance.now() || request.hostId !== slot.view.hostId)
                return deny();
            if (request.action !== 'list') {
                if (request.action === 'enqueue' || request.action === 'stop')
                    return deny();
                if (slot.pending || request.revision !== slot.view.revision)
                    return new Response(null, { status: 409 });
                if ('id' in request && !slot.view.items.some(i => i.id === request.id && i.state === 'waiting'))
                    return deny();
                slot.pending = { id: randomUUID(), request };
            }
            return Response.json({ view: slot.view, pending: !!slot.pending }, { headers: { 'cache-control': 'no-store' } });
        } });
    panels.set(id, slots);
    return async () => { if (panels.get(id) === slots)
        panels.delete(id); slots.clear(); await dispose(); };
}
