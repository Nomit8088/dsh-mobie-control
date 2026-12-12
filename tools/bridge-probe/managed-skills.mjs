// Offline characterization of installed DSH modules. No profile, filesystem skill provider or model.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bridge } from '../../packages/dsh-mobile-bridge/lib/bridge.js';
import { SessionService } from '../../packages/dsh-mobile-bridge/lib/sessions.js';

const [, , option, root] = process.argv;
assert.ok(option === '--runtime-root' && root, 'Expected --runtime-root <installed @deepseek-ai/dsh directory>');
const manifest = async dir => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
const host = await manifest(root);
const usesInboxLog = host.version === '0.2.2-rc.4';
assert.equal(host.name, '@deepseek-ai/dsh');
const bridgeDir = new URL('../../packages/dsh-mobile-bridge/', import.meta.url);
const bridgePackage = JSON.parse(await readFile(new URL('package.json', bridgeDir), 'utf8'));
const artifacts = {};
for (const file of ['bridge.js', 'sessions.js']) {
  const bytes = await readFile(new URL(`lib/${file}`, bridgeDir));
  artifacts[`bridge/${file}`] = { version: bridgePackage.version, sha256: createHash('sha256').update(bytes).digest('hex') };
}
async function load(name, entry = 'index.js') {
  const dir = await realpath(join(root, 'node_modules', '@deepseek-ai', name));
  const pkg = await manifest(dir);
  assert.equal(pkg.name, `@deepseek-ai/${name}`);
  const file = join(dir, 'lib', entry);
  artifacts[`${name}/${entry}`] = { version: pkg.version, sha256: createHash('sha256').update(await readFile(file)).digest('hex') };
  return import(pathToFileURL(file).href);
}
const { Context, Service } = await load('cordis');
const { SessionController, SessionSkillCatalog } = await load('dsh-api-session-controller');
const { SkillRegistry } = await load('dsh-skill');
const skillPlugin = await load('dsh-tool-skill');
const skills = new SkillRegistry(new Context());
const unregister = skills.register({ name: 'fixture-entry', source: 'fixture', description: 'User entry',
  invocation: { userInvocable: true, modelInvocable: false }, content: 'Inert fixture text.' });
skills.register({ name: 'fixture-model', source: 'fixture', description: 'Model entry',
  invocation: { userInvocable: false, modelInvocable: true }, content: 'Another inert fixture.' });

const sessionId = 'fixture-session';
const events = [];
const session = { id: sessionId, header: { id: sessionId, cwd: 'fixture' }, surface: { nodes: [] },
  get seq() { return events.length; }, eventAt: index => events[index], snapshotEvents: () => events.slice() };
const inbox = { nextTurn: [], nextStep: [] };
const agent = { id: sessionId, session, status: 'idle', inbox, followup: message => inbox.nextTurn.push(message) };
let live = false;
const ctx = {
  fiber: new Context().fiber,
  reflect: { provide() {} }, effect: callback => callback(), on() {}, plugin() {}, emit() {},
  get: name => name === 'skills' ? skills : undefined,
  typert: { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } },
  agents: { get: id => live && id === sessionId ? agent : undefined },
  sessions: { get: id => id === sessionId ? session : undefined, list: () => [] },
  sessionProjections: { register: () => ({ stateOf: () => ({ blank: true, lastPromptAt: null }) }), onEventChanged() {} },
  workingDirectory: { ensure: async current => { assert.equal(current, agent); return session.header.cwd; } },
  sessionQuery: { async observeSession(id) {
    assert.equal(id, sessionId);
    return { header: session.header, projections: { values: {} }, [Symbol.dispose]() {} };
  } },
  attachments: { admitPromptContent: async parts => parts },
  fileUploads: { registerAgentResolver: () => () => {}, bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }) },
};
const controller = new SessionController(ctx, {});
await controller[Service.init]();
const catalog = new SessionSkillCatalog(ctx);
const signal = AbortSignal.timeout(10_000);
for (const active of [false, true]) {
  live = active;
  const result = await catalog.list({ sessionId }, signal);
  assert.deepEqual(result.skills, [{ name: 'fixture-entry', description: 'User entry', modelInvocable: false }]);
}

const { ToolsService } = await load('dsh-tools');
const { ToolExecutionPipeline } = await load('dsh-tools', 'types/pipeline.js');
const toolContext = new Context();
toolContext.systemPrompt = { tools() {} };
const tools = new ToolsService(toolContext);
const steps = [];
skillPlugin.apply({ skills, workingDirectory: ctx.workingDirectory, tools,
  on(event, hook) { if (event === 'agent/pre-step') steps.push(hook); },
});
assert.ok(steps.length);
const tool = tools.get('skill', agent);
assert.ok(tool);
await assert.rejects(tool.execute({ name: 'fixture-entry' }, { agent, signal }), /not available for model invocation/);
assert.equal((await tool.execute({ name: 'fixture-model' }, { agent, signal })).name, 'fixture-model');
async function preStep(message) {
  const input = { agent, signal, messages: [message] };
  const run = steps.reduceRight((next, hook) => () => hook(input, next), async () => ({ kind: 'allow', messages: input.messages }));
  return (await run()).messages.filter(item => item.source.kind === 'skill-invocation').map(item => item.source.name);
}

// Enter after authentication, just like the Bridge dispatcher tests. Only the in-memory inbox receives data.
const bridge = new Bridge({ sessionController: controller, get: ctx.get }, {});
const scope = { accountId: 'fixture-account', nodeId: 'fixture-node', connectionId: 'fixture', authorize() {} };
const send = text => bridge.handleBotDshRequest(scope, { t: 'req', id: 'frame', method: 'session/send',
  args: { sessionId, requestId: 'fixture-request', mode: 'queue', content: [{ type: 'text', text }] } });
const text = '/fixture-entry';
bridge.sessions = new SessionService(controller);
try {
  assert.equal((await send(text)).value.accepted, true);
  assert.equal((await send(text)).value.duplicate, true);
  assert.equal(inbox.nextTurn.length, 1);
  const [message] = inbox.nextTurn;
  assert.equal(message.source.kind, 'user');
  assert.match(message.source.rpcId, /^bot_dsh_[0-9a-f]{64}$/);
  // An agent-level tool denial is separate from the pre-step expansion of a user invocation.
  const pipeline = new ToolExecutionPipeline({ tools, waterfall: (_target, _event, _exec, next) => next() });
  const prepare = current => pipeline.prepare({ agent: current, signal, name: tool.name,
    callId: 'fixture-call', arguments: { name: 'fixture-model' } });
  assert.equal((await prepare(agent)).kind, 'dispatch');
  let checks = 0;
  const dispose = tools.guard(exec => {
    checks++;
    if (exec.agent === agent && exec.name === tool.name) return 'fixture denied';
  });
  const denied = await prepare(agent);
  assert.equal(denied.kind, 'post-result');
  assert.equal(denied.result.error.message, 'fixture denied');
  assert.equal((await prepare({ id: 'other' })).kind, 'dispatch');
  assert.equal(checks, 2);
  assert.deepEqual(await preStep(message), ['fixture-entry']);
  assert.equal(checks, 2);
  dispose();
  assert.equal((await prepare(agent)).kind, 'dispatch');
  assert.deepEqual(await preStep({ ...message, content: [{ type: 'text', text: 'plain' }] }), []);
  unregister();
  assert.deepEqual(await preStep(message), []);
  assert.deepEqual((await catalog.list({ sessionId }, signal)).skills, []);

  // rc.4 indexes inbox insertion events. Earlier baselines must still dedupe the queue alone.
  if (usesInboxLog) {
    events.push({ type: 'agent/inbox/spliced', seq: 0, data: { inserted: [message] } });
  }
  // Replace only the Bridge cache. Verify dedupe with the queue evidence of the installed version.
  bridge.sessions.dispose();
  bridge.sessions = new SessionService(controller);
  assert.equal((await send(text)).value.accepted, true);
  assert.equal(inbox.nextTurn.length, 1);
  // Recreate both services with a simulated reloaded event, then with no surviving evidence.
  const recorded = JSON.stringify({ type: 'user/message', seq: 0, data: inbox.nextTurn.shift() });
  for (const historyAvailable of [true, false]) {
    events.length = 0;
    if (historyAvailable) events.push(JSON.parse(recorded));
    bridge.sessions.dispose();
    const restarted = new SessionController(ctx, {});
    await restarted[Service.init]();
    bridge.sessions = new SessionService(restarted);
    assert.equal((await send(historyAvailable ? 'changed' : text)).value.accepted, true);
    assert.equal(inbox.nextTurn.length, historyAvailable ? 0 : 1);
    if (historyAvailable) assert.equal(events[0].data.content[0].text, text);
    if (!historyAvailable && usesInboxLog) {
      // The synthetic followup left one queued message without any log entry.
      bridge.sessions.dispose();
      bridge.sessions = new SessionService(restarted);
      assert.equal((await send(text)).value.accepted, true);
      assert.equal(inbox.nextTurn.length, 2);
    }
  }
} finally {
  bridge.sessions.dispose();
}
console.log(JSON.stringify({ platform: process.platform, node: process.version, dsh: host.version, artifacts,
  fixture: 'in-memory agent, queue and events; no profile or model', coldAndLiveCatalog: true,
  modelDeniedUserEntry: true, agentGuardDeniedTool: true, preStepUsedToolGuard: false,
  botTextResolvedUserEntry: true, unregisteredEntryAbsent: true,
  queueDedupe: !usesInboxLog, inboxSpliceDedupe: usesInboxLog ? true : 'not tested',
  sameIdChangedTextAcknowledgedWithoutEnqueue: true, requeuedWithoutHistory: true,
  managedExecution: 'unproven' }, null, 2));
