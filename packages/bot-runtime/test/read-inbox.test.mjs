import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MAIL_CONNECTION, BotError } from '@dsh-mobile/protocol';
import { ConnectorAccessService } from '../lib/connector-access.js';
import { BotGoogleConnections, GOOGLE_DEFAULT_TARGET } from '../lib/google-connections.js';
import { BotMailConnections, QQ_MAIL_DEFAULT_TARGET } from '../lib/mail-connections.js';
import { BotLedger } from '../lib/ledger.js';
import { inboxProviders, uniqueMailBody } from '../lib/read-inbox.js';

const signal = new AbortController().signal;
const plan = (provider, action, args, prior = []) => provider.plan(action, JSON.stringify(args), prior);
const evidence = async (provider, action, args, prior) => {
  const { serverId, service } = provider.grant;
  const { text } = await plan(provider, action, args, prior).execute(signal);
  return { serverId, service, action, text };
};

function imap(state) {
  const stream = new Duplex({ read() {}, write(chunk, _, done) {
    const [tag, ...rest] = chunk.toString().trim().split(' ');
    const command = rest.join(' ');
    state.commands.push(rest[0] === 'LOGIN' ? 'LOGIN' : command);
    if (command.startsWith('EXAMINE ')) this.push(`* OK [UIDVALIDITY ${state.validity}] Valid\r\n`);
    else if (command.startsWith('UID SEARCH ')) this.push('* SEARCH 37\r\n');
    else if (command.startsWith('UID FETCH ')) {
      const header = command.includes('HEADER.FIELDS');
      const text = !header && state.mime || `Subject: report\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${header ? '' : '项目：team/one'}`;
      const size = Buffer.byteLength(text);
      this.push(`* 1 FETCH (UID ${state.uid} FLAGS () RFC822.SIZE ${size} BODY[] {${size}}\r\n${text})\r\n`);
    } else if (!['LOGIN', 'ID', 'LOGOUT'].includes(rest[0])) return done(new Error('unexpected command'));
    this.push(`${tag} OK done\r\n`);
    done();
  } });
  stream.push('* OK IMAP4rev1 ready\r\n');
  return stream;
}

function fixture(t) {
  const ledger = new BotLedger(':memory:');
  const encryptionKey = Buffer.alloc(32, 5);
  ledger.connectorAccess.setEncryptionKey(encryptionKey);
  const scope = { nodeId: 'node', botId: 'first', accountId: 'alice', threadId: 'thr_1', botGrantEpoch: 1,
    permissions: { search: true, browser: false, schedules: false, connectors: true } };
  const session = { ...scope, scope, loginSessionId: 'login', registrationId: 'registration', deviceId: 'device',
    deviceKeyFingerprint: 'fingerprint', leaseId: 'lease_1', bindingId: 'bb_1',
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, leaseExpiresAt: 20_000_000, loginAbsoluteExpiresAt: 20_000_000,
    context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MAIL_CONNECTION],
      connectorAccess: true, googleConnection: true, mailConnection: { providers: ['qq'] } } };
  const now = () => 1_000_000;
  const origin = 'https://cetus.example';
  const access = new ConnectorAccessService({ store: ledger.connectorAccess, platformId: 'platform', platformOrigin: origin, now,
    assertSessionAccess: s => s.scope.permissions, isBotEligible: (a, b) => a === 'alice' && b === 'first',
    listEligibleBots: () => [{ botId: 'first', displayName: 'First' }] });
  const state = { commands: [], urls: [], uid: 37, validity: 3, live: true, messages: [{ id: 'm1' }],
    payload: { mimeType: 'text/plain', body: { data: Buffer.from('项目：team/one').toString('base64url') } } };
  const assertAccess = () => { if (!state.live) throw new BotError('permission/denied'); };
  const google = new BotGoogleConnections({ clientId: 'fixture-client', clientSecret: 'fixture-secret', encryptionKey,
    publicOrigin: 'https://bot.cetus.example', fetch: async (input, init) => {
      const url = new URL(input);
      if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ sub: 'test', email: 'user@example.com', email_verified: true });
      if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600,
        scope: state.scopes });
      assert.equal(init.method, 'GET');
      state.urls.push(url);
      if (state.response) return state.response(url, init.signal);
      if (url.pathname.endsWith('/events')) return Response.json({ items: [{ id: 'e1', summary: '会面', description: '暂定' }] });
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: state.messages, nextPageToken: state.page });
      return Response.json({ id: url.pathname.split('/').at(-1), snippet: '项目：fake/snippet', payload: url.searchParams.get('format') === 'full'
        ? state.payload : { headers: [{ name: 'Subject', value: '报告' }] } });
    } }, ledger.google, 'platform', origin, assertAccess, now, access);
  const mail = new BotMailConnections({ encryptionKey, connect: async ({ host, port }) => {
    assert.equal(host, 'imap.qq.com'); assert.equal(port, 993); return imap(state);
  } }, ledger.mail, 'platform', origin, assertAccess, now, access);
  t.after(() => { google.close(); ledger.close(); });
  const ctx = { session, now, assertAccess, text: '核对会议', timeZone: 'Asia/Shanghai', options: { google, mail, ledger, connectorAccess: access } };
  async function grant(service, actions = ['search', 'read'], resource = { kind: service === 'calendar' ? 'primary' : 'account' }) {
    const target = service === 'mail' ? QQ_MAIL_DEFAULT_TARGET : GOOGLE_DEFAULT_TARGET;
    const expectedRevision = access.store.currentRevision(access.slotKey(session, target));
    const email = '123456@qq.com';
    const preview = await access.rpc(session, { schemaVersion: 1, action: 'preview', target, expectedRevision,
      change: { kind: 'service', policy: { service, actions, resource, groupRead: false, scheduleRead: false },
        ...(service === 'mail' ? { email } : {}) } });
    const operationId = `op_${randomBytes(16).toString('base64url')}`;
    const applied = await access.rpc(session, { schemaVersion: 1, action: 'apply', expectedRevision: preview.revision,
      previewId: preview.previewId, operationId });
    if (applied.state !== 'needs_auth') return;
    if (service === 'mail') {
      await mail.request(session, { action: 'connect', provider: 'qq', email, authCode: 'fixture-code', changeOperationId: operationId });
    } else {
      const attempt = google.request(session, { action: 'start', changeOperationId: operationId });
      const params = new URL(attempt.authorizationUrl).searchParams;
      state.scopes = params.get('scope');
      assert.ok(await google.callback(new URLSearchParams({ code: 'fixture', state: params.get('state') })));
    }
  }
  return { ctx, state, grant, get: service => inboxProviders(ctx).find(p => p.grant.service === service) };
}

test('catalog needs a current service grant and exposes no writes or unrelated connections', async t => {
  const { ctx, state, grant } = fixture(t);
  assert.deepEqual(inboxProviders(ctx), []);
  await grant('gmail', ['send']);
  assert.deepEqual(inboxProviders(ctx), []);
  await grant('calendar', ['search']);
  const [calendar] = inboxProviders(ctx);
  assert.deepEqual(calendar.grant.actions, ['search']);
  assert.equal(plan(calendar, 'read', { id: 'e1' }), null);
  assert.equal(plan(calendar, 'create_event', {}), null);
  assert.equal(state.urls.length, 0);
  ctx.session.context.negotiatedCaps = [BOT_CAP_CONNECTOR_ACCESS];
  assert.deepEqual(inboxProviders(ctx), []);
  ctx.session.context.negotiatedCaps.push(BOT_CAP_GOOGLE_CONNECTION);
  ctx.session.scope.accountId = 'other';
  assert.deepEqual(inboxProviders(ctx), []);
  ctx.session.scope.accountId = ctx.session.accountId;
  ctx.session.context.googleConnection = false;
  assert.deepEqual(inboxProviders(ctx), []);
  ctx.session.context.googleConnection = true;
  ctx.session.authEpoch.account++;
  assert.deepEqual(inboxProviders(ctx), []);
});

test('calendar sends each explicit interval with the turn zone and refuses guessed fields', async t => {
  const { ctx, state, grant, get } = fixture(t);
  await grant('calendar');
  const service = get('calendar');
  const first = { timeMin: '2026-04-20T08:00:00+08:00', timeMax: '2026-04-20T12:00:00+08:00' };
  const second = { timeMin: first.timeMax, timeMax: '2026-04-20T18:00:00+08:00', q: '会议' };
  for (const bad of [{}, { q: '下午' }, { ...first, timeMin: first.timeMax }, { ...first, calendarId: 'another' },
    { ...first, timeMin: '2026-02-30T08:00:00Z' }, { ...first, timeMin: '2026-04-20T08:00:00' }]) {
    assert.equal(plan(service, 'search', bad), null);
  }
  for (const bounds of [first, second]) {
    const item = await evidence(service, 'search', bounds);
    assert.match(item.text, /暂定/);
    const params = state.urls.at(-1).searchParams;
    for (const [key, value] of Object.entries({ ...bounds, timeZone: ctx.timeZone })) assert.equal(params.get(key), value);
  }
  assert.equal(state.urls.length, 2);
});

test('only one identified Gmail message and its actual body can supply project evidence', async t => {
  const { ctx, state, grant, get } = fixture(t);
  await grant('gmail');
  const service = get('gmail');
  const search = () => evidence(service, 'search', { query: '报告' });
  const read = (prior, id = 'm1') => plan(service, 'read', { id }, prior);
  assert.equal(read([]), null);
  assert.equal(service.plan('search', '{"query":"a","qu\\u0065ry":"b"}', []), null);
  assert.equal(plan(service, 'search', { query: '报告', action: 'send' }), null);
  state.page = 'next';
  await assert.rejects(search());
  state.page = undefined;
  state.messages.push({ id: 'm2' });
  const many = await search();
  assert.equal(read([many]), null);
  state.messages.pop();
  const one = await search();
  assert.doesNotMatch(one.text, /snippet|team/);
  assert.equal(uniqueMailBody([one]), null);
  assert.equal(read([one], 'm2'), null);
  const actual = await evidence(service, 'read', { id: 'm1' }, [one]);
  assert.equal(uniqueMailBody([one, actual]), '项目：team/one');
  assert.equal(uniqueMailBody([{ ...actual, serverId: 'other' }]), null);
  assert.equal(uniqueMailBody([actual, { ...actual, text: actual.text.replace('m1', 'm2') }]), null);
  for (const payload of [{}, { ...state.payload, filename: 'file.txt' }, { mimeType: 'text/plain', body: { data: 'YQ', size: 2 } },
    { mimeType: 'multipart/mixed', parts: [state.payload, state.payload] },
    { mimeType: 'text/plain', body: { data: Buffer.from('a'.repeat(1001)).toString('base64url') } }]) {
    state.payload = payload;
    await assert.rejects(read([one]).execute(signal));
  }
  ctx.text = '查看「邮件 ID m1」这句话';
  assert.equal(read([]), null);
  ctx.text = '请读 Gmail ID m1';
  assert.ok(read([]));
  assert.equal(read([], 'm2'), null);
});

test('cancelled or revoked Gmail reads cannot deliver late results or fetch more headers', async t => {
  const { state, grant, get } = fixture(t);
  await grant('gmail');
  const service = get('gmail');
  const search = () => plan(service, 'search', { query: '会议' });
  const abort = new AbortController();
  const wait = Promise.withResolvers();
  state.response = () => wait.promise;
  const stopped = search().execute(abort.signal);
  abort.abort(new DOMException('expired', 'TimeoutError'));
  await assert.rejects(stopped);
  const pending = search();
  const running = pending.execute(signal);
  await grant('gmail', []);
  wait.resolve(Response.json({ messages: [{ id: 'm1' }] }));
  await assert.rejects(running);
  await assert.rejects(pending.execute(signal));
  assert.equal(search(), null);
  assert.equal(get('gmail'), undefined);
  assert.equal(state.urls.length, 2);
});

test('same-label QQ mail binds authorized folder, UIDVALIDITY and UID without setting Seen', async t => {
  const { state, grant, get } = fixture(t);
  await grant('gmail');
  await grant('mail', ['search', 'read', 'send'], { kind: 'selected', ids: ['INBOX'] });
  const service = get('mail');
  assert.equal(service.grant.label, get('gmail').grant.label);
  assert.notEqual(service.grant.serverId, get('gmail').grant.serverId);
  assert.equal(plan(service, 'search', { query: 'report', folder: 'Sent' }), null);
  assert.equal(plan(service, 'send', { query: 'report' }), null);
  const one = await evidence(service, 'search', { query: 'report' });
  const read = () => evidence(service, 'read', { uid: 37 }, [one]);
  assert.equal(plan(service, 'read', { uid: 38 }, [one]), null);
  assert.equal(plan(service, 'read', { uid: 37 }, [{ ...one, serverId: 'google-gmail' }]), null);
  assert.equal(uniqueMailBody([one, await read()]), '项目：team/one');
  state.validity++;
  await assert.rejects(read());
  assert.equal(state.commands.filter(c => c.includes('BODY.PEEK[]')).length, 1);
  state.validity--;
  state.uid++;
  await assert.rejects(read());
  state.uid--;
  state.mime = 'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n项目：team/one';
  await assert.rejects(read());
  state.mime += '\r\n--b\r\nContent-Type: text/plain\r\n\r\n项目：team/two\r\n--b--';
  await assert.rejects(read());
  assert.ok(!state.commands.some(c => /SELECT|STORE|EXPUNGE|APPEND/.test(c)));
});
