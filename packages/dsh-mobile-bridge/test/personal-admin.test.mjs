import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const path = '/api/cetus/personal';
const origin = 'http://127.0.0.1:3101';
const owner = () => ({ id: 'browser', principal: { kind: 'owner' }, signal: new AbortController().signal });

async function fixture(t, setup = {}) {
  const { createPersonalAdmin } = await import('../src/personal-admin.ts');
  const state = { calls: [], peer: owner(), now: 0, closed: 0, origin, ...setup };
  const webServer = {
    getOrigin() { return state.origin; },
    register(route) { state.route = route; return () => { state.closed++; }; },
  };
  state.stop = createPersonalAdmin({ webServer }, {
    execute: async (input, guard) => { state.calls.push(input); return state.execute ? state.execute(input, guard) : { revision: 4 }; },
    now: () => state.now,
  });
  t.after(state.stop);
  state.post = async (input, { peer = state.peer, page, headers = {}, url = path, method = 'POST', socket = {}, duplicate } = {}) => {
    const text = typeof input === 'string' ? input : JSON.stringify(input);
    const request = Readable.from([Buffer.from(text)]);
    const target = new URL(state.origin);
    request.headers = { host: target.host, origin: target.origin, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)),
      'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'x-cetus-panel': 'personal-v1',
      ...(page ? { 'x-cetus-page': page.pageId, 'x-cetus-csrf': page.csrf } : {}), ...headers };
    request.rawHeaders = Object.entries(request.headers).flat();
    if (duplicate) request.rawHeaders.push(duplicate, 'extra');
    request.socket = { localAddress: '127.0.0.1', localPort: Number(target.port), remoteAddress: '127.0.0.1', ...socket };
    request.url = url;
    request.method = method;
    const result = {};
    await state.route.handler(request, {
      writeHead(status, headers) { result.status = status; result.headers = headers; },
      end(body) { result.data = body ? JSON.parse(body) : null; this.writableFinished = true; this.destroyed = true; request.socket.destroyed = true; },
    }, peer);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(result.headers['access-control-allow-origin'], undefined);
    return result;
  };
  return state;
}

test('management registers only for a literal loopback WebServer with the authenticated exact-route contract', async t => {
  for (const origin of ['http://0.0.0.0:3000', 'http://10.0.0.2:3101', 'http://desk.local:3101', 'file:///ui']) {
    assert.equal((await fixture(t, { origin })).route, undefined);
  }
  const { route } = await fixture(t);
  assert.equal(route.kind, 'exact');
  assert.equal(route.path, path);
  assert.equal(route.auth, 'required');
});

test('only the current loopback owner can open a page. Reject proxy, cross-origin, ambiguous and preview requests', async t => {
  const f = await fixture(t);
  for (const options of [
    { peer: null }, { peer: { ...owner(), principal: { kind: 'viewer' } } }, { peer: { ...owner(), signal: AbortSignal.abort() } },
    { method: 'GET' }, { method: 'OPTIONS' }, { url: `${path}?token=secret` }, { url: '/api/other/../cetus/personal' },
    { socket: { remoteAddress: '192.168.0.5' } }, { socket: { localAddress: '192.168.0.5' } }, { socket: { localAddress: '::1' } }, { socket: { localPort: 5000 } },
    { headers: { origin: 'null' } }, { headers: { origin: 'https://attacker.invalid' } }, { headers: { host: 'localhost:3101' } },
    { headers: { 'sec-fetch-site': 'cross-site' } }, { headers: { 'x-cetus-panel': '1' } }, { headers: { 'content-type': 'text/plain' } },
    ...['forwarded', 'via', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'x-cetus-dev-preview'].map(k => ({ headers: { [k]: 'test' } })),
    { duplicate: 'Host' }, { duplicate: 'Origin' }, { headers: { 'content-length': '9999999' } },
  ]) {
    const result = await f.post({ action: 'open' }, options);
    assert.ok(result.status >= 400, JSON.stringify(options));
    assert.equal(result.data?.csrf, undefined);
  }
  assert.deepEqual(f.calls, []);
});

test('scope page sessions to one owner, require CSRF, expire, dispose and recheck before replying', async t => {
  const f = await fixture(t);
  const page = (await f.post({ action: 'open' })).data;
  assert.match(page.csrf, /^[\w-]{43}$/);
  const action = { action: 'disable', revision: 4 };
  for (const options of [{}, { page, peer: owner() }, { page: { ...page, csrf: 'x'.repeat(43) } }, { page: { ...page, pageId: 'other' } },
    { page, duplicate: 'x-cetus-csrf' }, { page, headers: { via: 'proxy' } }]) {
    assert.equal((await f.post(action, options)).status, 403);
  }
  for (const invalid of [{ action: 'disable' }, { action: 'decide', revision: -1 }, { action: 'unexpected', revision: 4 },
    '{"action":"disable","action":"status"}', 'bad', '{}']) {
    assert.equal((await f.post(invalid, { page })).status, 400);
  }
  assert.equal((await f.post(action, { page })).status, 200);
  assert.deepEqual(f.calls, [action]);
  f.now += 600_000;
  assert.equal((await f.post(action, { page })).status, 403);
  const updated = (await f.post({ action: 'open' })).data;
  assert.notEqual(updated.csrf, page.csrf);
  assert.equal((await f.post({ action: 'close' }, { page: updated })).status, 200);
  assert.equal((await f.post(action, { page: updated })).status, 403);
  const final = (await f.post({ action: 'open' })).data;
  f.execute = () => { f.stop(); return { invite: 'secret' }; };
  const reply = await f.post({ action: 'status' }, { page: final });
  assert.equal(reply.status, 403);
  assert.equal(reply.data?.invite, undefined);
  assert.equal((await f.post(action, { page: final })).status, 403);
  f.stop();
  assert.equal(f.closed, 1);
});

test('only safe service codes leave management. An aborted owner never receives a delayed invitation', async t => {
  const abort = new AbortController();
  const f = await fixture(t, { peer: { ...owner(), signal: abort.signal } });
  const page = (await f.post({ action: 'open' })).data;
  f.execute = () => { throw Object.assign(new Error('secret'), { code: 'operation/conflict' }); };
  const stale = await f.post({ action: 'disable', revision: 3 }, { page });
  assert.deepEqual(stale.data, { code: 'operation/conflict' });
  f.execute = () => { throw Object.assign(new Error('secret'), { code: 'secret' }); };
  assert.ok(!JSON.stringify((await f.post({ action: 'status' }, { page })).data).includes('secret'));
  let guarded = false;
  f.execute = (_input, guard) => {
    guard();
    abort.abort();
    assert.throws(guard, { code: 'auth/invalid' });
    guarded = true;
    return { invite: 'secret' };
  };
  assert.equal((await f.post({ action: 'status' }, { page })).status, 403);
  assert.equal(guarded, true);
});

test('invitation polling, system VPN and domain handoff require a live owner page and positive revision', async t => {
  const f = await fixture(t);
  const page = (await f.post({ action: 'open' })).data;
  for (const input of [{ action: 'vpnEnable', host: '100.68.0.10' }, { action: 'vpnDisable' },
    { action: 'watch', inviteId: 'i' }, { action: 'release', confirm: 'retire-personal' }]) {
    assert.equal((await f.post(input, { page })).status, 400);
    const command = { ...input, revision: 3 };
    assert.equal((await f.post(command)).status, 403);
    assert.equal((await f.post(command, { page, peer: owner() })).status, 403);
    assert.equal((await f.post(command, { page })).status, 200);
    assert.deepEqual(f.calls.at(-1), command);
  }
  assert.equal(f.calls.length, 4);
});

test('a phone can finish after the owner response closed, only while that owner page is still active', async t => {
  let commit;
  const f = await fixture(t, { execute: (_input, guard) => { commit = guard; return { revision: 5 }; } });
  const page = (await f.post({ action: 'open' })).data;
  const decision = { action: 'decide', revision: 4, inviteId: 'i', bindingId: 'b', decision: 'allow' };
  assert.equal((await f.post(decision, { page })).status, 200);
  assert.doesNotThrow(commit);
  await f.post({ action: 'close' }, { page });
  assert.throws(commit, { code: 'auth/invalid' });
});

const runtime = process.env.DSH_PHASE_A_RUNTIME_ROOT;
test('isolated RC1 WebServer passes the admitted owner to the exact loopback handler and revokes the route on dispose',
  { skip: runtime ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to an RC1 installation' }, async t => {
    const installed = name => import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai', name, 'lib/index.js')).href);
    const { Context } = await installed('cordis');
    const { WebServer } = await installed('dsh-host-webserver');
    const { createPersonalAdmin } = await import('../src/personal-admin.ts');
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    const fixturePeer = owner();
    let admission = { kind: 'deny', status: 401 };
    ctx.on('webserver/authorize', (_request, policy) => policy === 'required' ? admission : undefined);
    const fiber = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
    await fiber.await();
    const base = ctx.get('webServer').getOrigin();
    let calls = 0;
    const close = createPersonalAdmin(ctx, { async execute() { calls++; return { revision: 1 }; } });
    t.after(close);
    const post = (action, page) => fetch(base + path, { method: 'POST', mode: 'same-origin', redirect: 'error',
      headers: { origin: base, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-cetus-panel': 'personal-v1',
        ...(page ? { 'x-cetus-page': page.pageId, 'x-cetus-csrf': page.csrf } : {}) }, body: JSON.stringify({ action }),
      signal: AbortSignal.timeout(3000) });
    assert.equal((await post('open')).status, 401);
    admission = { kind: 'allow', peer: fixturePeer };
    const response = await post('open');
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal((await post('status', page)).status, 200);
    admission = { kind: 'allow', peer: owner() };
    assert.equal((await post('status', page)).status, 403);
    close();
    assert.equal((await post('status', page)).status, 404);
    assert.equal(calls, 1);
  });

test('the client adds an independent remote settings entry and keeps bundle settings as a fallback', () => {
  let registration, dictionary;
  const slots = [], cleanup = [];
  const window = { __ModuleLoader__: { load: value => { registration = value; } } };
  runInNewContext(readFileSync(new URL('../client/index.js', import.meta.url), 'utf8'), { window });
  const client = registration.factory(name => { assert.equal(name, 'react'); return {}; });
  client.apply({
    effect(run) { cleanup.push(run()); },
    locale: { bind: () => key => dictionary.zh[key], register(_, value) { dictionary = value; return () => {}; } },
    configForms: { whileServed: (_, register) => register() },
    slots: { inject: (_, register) => register(), register(options) { slots.push(options); return () => slots.splice(slots.indexOf(options), 1); } },
  });
  assert.equal(slots.find(s => s.name === 'plugins.bundle.config').key, '@dsh-mobile/bridge');
  const remote = slots.find(s => s.name === 'settings.remoteConnection.extensions');
  assert.equal(remote.id, 'cetus-personal');
  assert.equal(remote.label(), '连接 Cetus 手机');
  assert.deepEqual(Object.keys(dictionary.zh).sort(), Object.keys(dictionary.en).sort());
  cleanup.reverse().forEach(stop => stop());
  assert.equal(slots.length, 0);
});

test('client requests are same-origin only and never put page proofs in URLs or retry a failed write', async () => {
  let registration;
  const calls = [];
  const window = { location: new URL(origin), __ModuleLoader__: { load: value => { registration = value; } } };
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ code: 'operation/conflict' }, { status: 409 });
  };
  runInNewContext(readFileSync(new URL('../client/index.js', import.meta.url), 'utf8'), { window, fetch, URL });
  const { personalRequest } = registration.factory(() => ({})).__test;
  const page = { pageId: 'page-secret', csrf: 'proof' };
  const command = { action: 'disable', revision: 8 };
  await assert.rejects(personalRequest(command, page), { code: 'operation/conflict' });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, origin + path);
  assert.equal(init.method, 'POST');
  assert.equal(init.mode, 'same-origin');
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.cache, 'no-store');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['x-cetus-page'], page.pageId);
  assert.equal(init.headers['x-cetus-csrf'], page.csrf);
  assert.deepEqual(JSON.parse(init.body), command);
  window.top = {};
  await assert.rejects(personalRequest(command, page), { code: 'auth/invalid' });
  window.top = window;
  window.location = new URL('http://192.168.1.2:3101');
  await assert.rejects(personalRequest(command, page), { code: 'auth/invalid' });
  assert.equal(calls.length, 1);
});

test('client scope edits stay explicit per session, retain the deadline, and allow at most one selected workspace', () => {
  let registration;
  const window = { __ModuleLoader__: { load: value => { registration = value; } } };
  runInNewContext(readFileSync(new URL('../client/index.js', import.meta.url), 'utf8'), { window });
  const { changeScope, keepInviteImage } = registration.factory(() => ({})).__test;
  const original = { rules: [], validUntil: 42 };
  const one = changeScope(original, 'session', 'a', ['session.read']);
  const two = changeScope(one, 'session', 'b', ['session.read', 'session.send']);
  const three = changeScope(two, 'workspace', 'a', ['session.create']);
  const four = changeScope(three, 'workspace', 'b', ['session.create']);
  assert.deepEqual(original, { rules: [], validUntil: 42 });
  assert.deepEqual(JSON.parse(JSON.stringify(four)), { rules: [
    { type: 'session', id: 'a', actions: ['session.read'] },
    { type: 'session', id: 'b', actions: ['session.read', 'session.send'] },
    { type: 'workspace', id: 'b', actions: ['session.create'] },
  ], validUntil: 42 });
  assert.equal(changeScope(four, 'session', 'b', null).rules.length, 2);
  const old = { enabled: true, invite: { inviteId: 'a', svg: '<svg/>' } };
  const same = { enabled: true, invite: { inviteId: 'a' } };
  assert.equal(keepInviteImage(old, same).invite.svg, '<svg/>');
  for (const next of [{ ...same, blocked: true }, { ...same, enabled: false }, { ...same, pending: {} }, { ...same, invite: { inviteId: 'b' } }, {}]) {
    assert.equal(keepInviteImage(old, next).invite?.svg, undefined);
  }
});

test('sensitive capabilities require independent checkboxes, a readable session and current host availability', () => {
  let registration;
  const window = { __ModuleLoader__: { load: value => { registration = value; } } };
  runInNewContext(readFileSync(new URL('../client/index.js', import.meta.url), 'utf8'), { window });
  const { changeScope, sessionActions, toggleSessionAction, grantAvailable } = registration.factory(() => ({})).__test;
  const row = { sessionId: 's', canSend: true, canApprove: true, canAnswer: true, canReadFiles: true };
  const read = changeScope({ rules: [] }, 'session', 's', ['session.read']);
  assert.deepEqual(JSON.parse(JSON.stringify(sessionActions.map(({ action, flag }) => [action, flag]))), [
    ['session.send', 'canSend'], ['pending.approval', 'canApprove'], ['pending.question', 'canAnswer'], ['file.read', 'canReadFiles'],
  ]);
  let scope = read;
  for (const { action, flag } of sessionActions) {
    const next = toggleSessionAction(scope, row, action, true);
    assert.deepEqual([...next.rules[0].actions], [...scope.rules[0].actions, action]);
    assert.equal(grantAvailable(next.rules[0], row), true);
    assert.equal(grantAvailable(next.rules[0], { ...row, [flag]: false }), false);
    assert.equal(grantAvailable(next.rules[0], { ...row, sessionId: 'other' }), false);
    assert.equal(toggleSessionAction(scope, { ...row, [flag]: false }, action, true), scope);
    scope = next;
  }
  assert.deepEqual([...read.rules[0].actions], ['session.read']);
  assert.deepEqual([...toggleSessionAction(scope, row, 'session.send', false).rules[0].actions],
    ['session.read', 'pending.approval', 'pending.question', 'file.read']);
  const removed = changeScope(scope, 'session', 's', null);
  assert.equal(toggleSessionAction(removed, row, 'pending.approval', true), removed);
  assert.equal(grantAvailable({ type: 'session', id: 's', actions: ['file.read'] }, row), false);
});
