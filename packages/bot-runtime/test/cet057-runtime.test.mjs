import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { BrowserReviewTurn } from '../lib/engine/browser-review.js';

const digest = text => createHash('sha256').update(text).digest('hex');
const project = 'team/ops';
const turnId = 'turn_active';
const read = { action: 'get', schemaVersion: 1, threadId: 'thread', turnId };

function setup(options = {}) {
  const signal = new AbortController();
  const bridge = { browserGeneration: 1, daemonId: 'mac', browserReady: true, controlMode: 'idle' };
  const history = new Map();
  const grant = { status: 'enabled', grantEpoch: 1 };
  const settings = { enabled: true, revision: 1, execPolicy: 'always_ask' };
  const audit = [];
  let now = Date.now();
  const ledger = {
    getGrantStatus: () => grant,
    getBotComputerSettings: () => settings,
    privateRecords: { card: (_, id) => history.get(id), trustChanged() {} },
    appendAudit: event => audit.push(event),
  };
  const turn = new BrowserReviewTurn({
    stage: 'enforce', signal: signal.signal, ledger, bridge, settings: { ...settings }, turnId,
    scope: { botGrantEpoch: 1, accountId: 'account', botId: 'bot', nodeId: 'host', threadId: 'thread' },
    userIntent: '在 GitLab 项目中查询本周分给我的未关闭议题', assertAccess() {}, now: () => now, ...options,
  });
  const tabId = randomUUID();
  function details(patch = {}) {
    const evidence = { action: 'click', field: 'page', value: '2', kind: 'paginate', origin: 'https://gitlab.com',
      project, projectHash: digest(`/${project}/-/issues`), tabId, token: randomUUID(), targetHash: digest(randomUUID()),
      expiresAt: now + 60_000, ref: 'e1', ...patch };
    const input = { action: 'click', ref: 'e1' };
    const host = 'gitlab.com';
    return { pending: { generation: 1, input, evidence, host }, preview: { ...input, host, label: '下一页' } };
  }
  const start = async () => {
    const first = details();
    const { review } = await turn.evaluate(first, 'first', false);
    assert.equal(review.source, 'human');
    history.set('first', { confirmId: 'first', decision: 'pending', expiresAt: now + 50_000 });
    const { trust } = turn.trust(read);
    assert.equal(trust.scopeId, review.scopeId);
    assert.equal(trust.active, false);
    assert.match(trust.target, /任意页/);
    assert.doesNotMatch(JSON.stringify({ review, trust, audit }), new RegExp(first.pending.evidence.token));
    const args = { ...read, action: 'grant', scopeId: review.scopeId };
    assert.equal(turn.trust(args).trust.active, true);
    assert.equal(first.pending.autoCheck, undefined);
    history.set('first', { confirmId: 'first', decision: 'approved', execution: 'succeeded' });
    return args;
  };
  return { turn, details, start, signal, bridge, grant, settings, history, audit, advance: () => now += 61_000 };
}

for (const [name, change] of [
  ['new tab', () => ({ tabId: randomUUID() })],
  ['different project', () => ({ project: 'team/next', projectHash: digest('/team/next/-/issues') })],
  ['different kind', () => ({ field: 'scope', kind: 'query', value: 'assigned_to_me' })],
  ['unrelated origin', () => ({ origin: 'https://example.org' })],
  ['mismatched ref', () => ({ ref: 'e99' })],
  ['expired evidence', () => ({ expiresAt: Date.now() - 1 })],
]) test(`CET-057 turn trust fails closed on ${name}`, async () => {
  const { start, turn, details } = setup();
  const grant = await start();
  const next = details(change());
  assert.equal((await turn.evaluate(next, 'next', false)).review.source, 'human');
  assert.equal(next.pending.autoCheck, undefined);
  assert.equal(turn.trust(read).trust, undefined);
  const returned = await turn.evaluate(details(), 'return', false);
  assert.equal(returned.review.scopeId, undefined);
  assert.equal(returned.review.reason, 'revoked');
  assert.throws(() => turn.trust(grant), { code: 'private/stale' });
});

for (const [name, change] of [
  ['daemon replacement', f => f.bridge.browserGeneration++],
  ['human takeover', f => f.turn.invalidate()],
  ['grant rotation', f => f.grant.grantEpoch++],
  ['policy change', f => f.settings.revision++],
  ['disconnection', f => f.signal.abort()],
  ['navigating away and returning', f => { f.turn.beforeAction({ action: 'open' }); f.turn.beforeAction({ action: 'back' }); }],
  ['expiry', f => f.advance()],
  ['explicit revocation', (f, grant) => f.turn.trust({ ...grant, action: 'revoke' })],
]) test(`CET-057 final dispatch fence rejects ${name} after an allow decision`, async () => {
  const f = setup();
  const grant = await f.start();
  const next = f.details({ value: '3' });
  const { review } = await f.turn.evaluate(next, 'next', false);
  assert.equal(review.source, 'trust');
  assert.equal(review.scopeId, grant.scopeId);
  assert.equal(next.pending.autoCheck(), true);
  f.history.set('next', { confirmId: 'next', decision: 'approved', execution: 'running' });
  change(f, grant);
  assert.equal(next.pending.autoCheck(), false);
  assert.throws(() => f.turn.trust(grant), { code: 'private/stale' });
});

test('CET-057 a denied or unconfirmed original action cannot activate an automation chain', async () => {
  for (const card of [{ decision: 'declined', execution: 'not_executed' }, { decision: 'approved', execution: 'unknown' }]) {
    const f = setup();
    await f.start();
    f.history.set('first', card);
    assert.equal((await f.turn.evaluate(f.details(), 'next', false)).review.source, 'human');
  }
});

test('CET-057 shadow and ambiguous requests do not offer a turn grant', async () => {
  for (const config of [{ stage: 'shadow' }, { userIntent: '每一步都先问我。' }]) {
    const { turn, details } = setup(config);
    const { review } = await turn.evaluate(details(), 'first', false);
    assert.equal(review.source, 'human');
    assert.equal(review.scopeId, undefined);
  }
});

test('CET-057 consumed proof, unknown receipt and expired grant disable turn trust', async () => {
  for (const scenario of ['consumed', 'unknown', 'expired']) {
    const f = setup();
    const details = f.details();
    await f.turn.evaluate(details, 'first', false);
    f.history.set('first', { confirmId: 'first', decision: 'pending', expiresAt: Date.now() + 60_000 });
    const { trust } = f.turn.trust(read);
    const grant = { ...read, scopeId: trust.scopeId, action: 'grant' };
    f.turn.trust(grant);
    assert.throws(() => f.turn.trust(grant), { code: 'private/stale' });
    f.history.set('first', { confirmId: 'first', decision: 'approved', execution: scenario === 'unknown' ? 'unknown' : 'succeeded' });
    if (scenario === 'expired') f.advance();
    const retry = scenario === 'consumed' ? details : f.details();
    assert.equal((await f.turn.evaluate(retry, 'next', false)).review.source, 'human');
    assert.equal(f.turn.trust(read).trust, undefined);
    assert.equal((await f.turn.evaluate(f.details(), 'retry', false)).review.reason, 'revoked');
  }
});
