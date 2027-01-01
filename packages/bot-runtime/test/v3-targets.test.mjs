import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_CAP_DISPATCH_PLAN } from '@dsh-mobile/protocol';
import { ActionTools } from '../lib/engine/action-tools.js';
import { ExecutionTargets } from '../lib/execution-target.js';
import { RouteOptions } from '../lib/route-options.js';
import { createDshDispatchTools } from '../lib/capabilities/dsh-dispatch.js';
import { fixture, topic, turnId, threadId, delegation, mac, win, authorization, id } from './v3-dispatch.fixture.mjs';

const [intent, ...others] = delegation.split(/[，。]/u).filter(Boolean);
const query = { intent, additionalItems: others.map(intent => ({ intent })) };
const request = items => ({ action: 'create_and_send', instruction: intent, targetRef: items[0].targetRef,
  additionalItems: others.map((instruction, i) => ({ instruction, targetRef: items[i + 1].targetRef, dependsOn: [[], [1, 2], [3]][i] })) });

function setup(t, text = delegation, enabled = true, marker = true) {
  const f = fixture(t), { dsh, data, session } = f;
  if (marker) session.context.dispatchPlan = true;
  else delete session.context.dispatchPlan;
  if (!enabled) session.context.negotiatedCaps = session.context.negotiatedCaps.filter(c => c !== BOT_CAP_DISPATCH_PLAN);
  const controller = new AbortController(), signal = controller.signal;
  const hosts = dsh.authorizedHosts();
  hosts[0].displayName = 'Mac mini';
  const routes = new Map();
  const state = { revision: 1, choices: [], presented: 0 };
  dsh.turnGrant = () => ({ revision: state.revision, hosts: hosts.map(({ hostId, grantEpoch }) => ({ hostId, grantEpoch })) });
  dsh.read = async (_, req, _signal, allowed) => {
    if (req.action === 'list_hosts') return { hosts: hosts.filter(h => allowed.has(h.hostId)).map(h => ({ ...h, online: true })) };
    assert.ok(allowed.has(req.hostId));
    if (req.action === 'list_workspaces') return { workspaces: [{ workspaceId: 'client', title: 'client', directoryDigest: state[req.hostId] }] };
    assert.equal(req.action, 'list_sessions');
    return { sessions: req.hostId === win ? [{ workspaceId: 'client', sessionId: 'windows', title: 'Compatibility' }] : [], hasMore: false };
  };
  const prepare = dsh.prepare;
  dsh.prepare = async (...args) => {
    const target = await prepare(...args);
    return { ...target, ...(target.sessionId && { sessionName: 'Compatibility' }) };
  };
  const targets = new ExecutionTargets({ service: dsh, actor: session, hosts: data.visible, threadId, turnId, text, signal, personal: false });
  const { tools } = createDshDispatchTools({ service: dsh, session, hosts: data.visible, signal, targets, aggregate: true,
    checkTurn: () => signal.throwIfAborted(), consumeApproval: assert.fail, onReceipt: assert.fail,
    async routeChoice(directory, signal, check) {
      const i = directory.planItem;
      state.choices.push(i);
      if (state.decline === i) return;
      const route = new RouteOptions(threadId, `user:${turnId}`, directory, check, signal);
      routes.set(i, route);
      const page = route.list({});
      const choice = page.options.find(o => o.hostLabel === (i === 3 ? 'Windows' : 'Mac mini') && o.mode === 'new');
      assert.ok(choice);
      await route.select({ expectedRevision: page.revision, optionId: choice.optionId, operationId: id() });
      return route.wait();
    },
    presentDispatchSheet(choice) {
      state.presented++;
      return f.service.presentVerified(session, topic, turnId, `user:${turnId}`, choice, signal);
    },
  });
  const projected = new ActionTools().project(tools, text, 'scope', true, undefined, data.visible).tools;
  const resolver = projected.bot_resolve_execution_target;
  const resolve = () => resolver.execute(resolver.inputSchema.parse(query), {});
  const present = items => projected.bot_dsh_dispatch.beforeApproval(request(items), {}).then(r => r.output);
  return { ...f, resolver, routes, state, resolve, present, controller, projected };
}

test('V3 aggregate resolves each job on its own host, waits for individual choices and opens one real dispatch plan', async t => {
  const f = setup(t);
  const [result, duplicate] = await Promise.all([f.resolve(), f.resolve()]);
  assert.deepEqual(result, duplicate);
  assert.equal(result.requiresClarification, false);
  assert.deepEqual(result.items.map(i => i.host), ['Mac mini', 'Windows', 'Windows', 'Mac mini']);
  assert.deepEqual(f.state.choices, [1, 3, 4]);
  assert.equal(new Set(result.items.map(i => i.targetRef)).size, 4);
  assert.equal((await f.present(result.items)).opened, true);
  assert.equal(f.state.presented, 1);
  assert.equal(f.data.sent.length + f.data.opened.length, 0);
  const view = await f.plan();
  const previews = await Promise.all(view.items.map(({ previewId }) => f.rpc('preview', { previewId }).then(r => r.preview)));
  assert.deepEqual(previews.map(p => p.target.hostId), [mac, win, win, mac]);
  assert.deepEqual(previews.map(p => p.target.mode), ['create', 'continue', 'create', 'create']);
  await f.control(view, 'authorize', { items: previews.slice(0, 2).map(authorization) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.data.sent.map(item => item.bound.target.hostId).sort(), [mac, win]);
});

test('V3 aggregate rejects swapped or repeated references, cross-turn references and a replaced choice', async t => {
  const f = setup(t), other = setup(t);
  const { items } = await f.resolve();
  const foreign = await other.resolve();
  for (const refs of [[items[0], items[0], ...items.slice(2)], [items[0], items[1], items[3], items[2]], foreign.items]) {
    assert.equal((await f.present(refs)).ok, false);
  }
  const route = f.routes.get(3), page = route.list({});
  await route.select({ expectedRevision: page.revision, optionId: page.options[0].optionId, operationId: id() });
  assert.equal((await f.present(items)).ok, false);
  assert.equal(f.state.presented, 0);
  assert.deepEqual((await f.plan()).items, []);
});

test('V3 aggregate cannot use a changed directory, stale grant, closed turn or changed prepared host', async t => {
  for (const change of [f => { f.state[win] = 'changed'; }, f => f.state.revision++, f => f.controller.abort(),
    f => { const prepare = f.dsh.prepare; f.dsh.prepare = async (...args) => ({ ...await prepare(...args), host: f.dsh.authorizedHosts()[0] }); }]) {
    const f = setup(t), { items } = await f.resolve();
    change(f);
    assert.equal((await f.present(items)).ok, false);
    assert.equal(f.state.presented, 0);
  }
});

test('V3 aggregate keeps shared exclusions, refuses invented clauses and never falls back on an unanswered choice', async t => {
  const excluded = setup(t, `${delegation}排除 Windows。`);
  const result = await excluded.resolve();
  assert.equal(result.requiresClarification, true);
  assert.deepEqual(result.items, []);
  const f = setup(t);
  await assert.rejects(f.resolver.execute({ ...query, intent: '让 Linux 修改官网' }, {}), { code: 'dsh/target-changed' });
  f.state.decline = 3;
  assert.deepEqual(await f.resolve(), { complete: true, requiresClarification: true, planItem: 3, items: [] });
  await assert.rejects(f.resolver.execute({ intent }, {}), { code: 'dsh/target-changed' });
  assert.equal(f.state.presented, 0);
  for (const legacy of [setup(t, delegation, false), setup(t, delegation, true, false)]) {
    assert.equal(legacy.resolver.inputSchema.safeParse(query).success, false);
    assert.equal(legacy.projected.bot_dsh_dispatch.inputSchema.safeParse(request(Array(4).fill({ targetRef: 'fake' }))).success, false);
  }
});
