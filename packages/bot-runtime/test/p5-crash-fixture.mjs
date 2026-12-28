import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TaskJournal } from '@dsh-mobile/protocol/task-journal';
import { CordisTaskHost } from '../../dsh-mobile-bridge/lib/task-cordis-host.js';
import { TaskCommands } from '../lib/task-command.js';
import { TaskService } from '../lib/task-service.js';

export const scope = { platformId: 'platform', nodeId: 'node', accountId: 'owner', botId: 'demo', spaceId: 'dev',
  threadId: 'topic', deviceId: 'phone', deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 2 };
const target = { hostId: 'mac', projectId: 'demo', workspaceId: 'ws', versionFamily: '4.x', title: 'Same',
  registered: true, archived: false, online: true, environmentRevision: 3, catalogRevision: 5, grantEpoch: 2,
  policyRevision: 7, switchRevision: 1, enforceableActions: ['inspect'], connectorRevisions: {}, skillIds: [], skillDigest: 'a'.repeat(64) };
const message = { messageId: 'human', threadId: scope.threadId, spaceId: scope.spaceId, sourceRevision: 1,
  source: 'human', text: '  只分析，不改动。\r\n' };
const now = () => 1_700_000_000_000;

// Synthetic controller storage is independent of both journals. Never deduplicate calls in the fixture.
function controller(dir, cut, history) {
  const rootDir = realpathSync.native(dir);
  const db = new DatabaseSync(join(rootDir, 'external.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS calls(kind TEXT, session TEXT, request TEXT);
    CREATE TABLE IF NOT EXISTS writes(kind TEXT, request TEXT);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS events(session TEXT, data TEXT)`);
  const ids = () => db.prepare('SELECT id FROM sessions').all().map(row => row.id);
  const events = id => db.prepare('SELECT data FROM events WHERE session=? ORDER BY rowid').all(id).map(row => JSON.parse(row.data));
  function append(id, batch) {
    let seq = events(id).length;
    for (const event of batch) {
      assert.equal(event.seq, seq++);
      db.prepare('INSERT INTO events VALUES (?,?)').run(id, JSON.stringify(event));
    }
  }
  const sessionController = {
    async create({ workspaceId, sessionId }) {
      db.prepare("INSERT INTO calls VALUES ('bind',?,NULL)").run(sessionId);
      assert.equal(workspaceId, target.workspaceId);
      cut('bind', 'called');
      db.prepare('INSERT INTO sessions VALUES (?)').run(sessionId);
      cut('bind', 'received');
      return { sessionId };
    },
    async prompt({ sessionId, requestId, mode, content }, signal) {
      db.prepare("INSERT INTO calls VALUES ('message',?,?)").run(sessionId, requestId);
      signal.throwIfAborted();
      assert.equal(mode, 'queue');
      assert.ok(ids().includes(sessionId));
      assert.deepEqual(content, [{ type: 'text', text: message.text }]);
      cut('message', 'called');
      const item = { id: 'inbox', role: 'user', source: { kind: 'user', rpcId: requestId }, content };
      const batch = [['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [item] }]];
      if (history !== 'queued') batch.push(['turn/start', { turn: 7 }],
        ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
        ['step/start', { turn: 7, step: 1 }], ['user/message', item]);
      if (history === 'completed') batch.push(['step/end', { turn: 7, step: 1 }], ['turn/end', { turn: 7, reason: { kind: 'completed' } }]);
      append(sessionId, batch.map(([type, data], seq) => ({ type, data, seq, time: now() + seq })));
      cut('message', 'received');
      return { accepted: true };
    },
  };
  const sessionPersistence = () => ({
    async flush() { assert.equal(db.isTransaction, false); },
    async open(id, access) {
      if (!ids().includes(id)) throw new Error('missing session');
      return { id, access, header: { id, cwd: rootDir }, inheritedEventCount: 0, async read(offset) { return { events: events(id).slice(offset) }; },
        async append(batch) { assert.equal(access, 'write'); append(id, batch); }, async flush() {}, async close() {} };
    },
  });
  const envId = `env_${target.workspaceId}`;
  const envResources = [{ kind: 'dir', path: rootDir }];
  const ws = () => ({ id: target.workspaceId, title: target.title, defaultEnvironmentId: envId, resources: envResources, path: rootDir, sessionIds: ids() });
  const workspaceRegistry = () => ({
    archivedSessionIds: [],
    list: () => [ws()],
    get: id => id === target.workspaceId ? ws() : undefined,
    resolveBySession: sid => ids().includes(sid) ? ws() : undefined,
    environments: {
      get: id => id === envId ? { id, resources: envResources } : undefined,
      mainDirectory: id => id === envId ? rootDir : undefined,
    },
  });
  return { rootDir, db, ids, events, sessionController, sessionPersistence, workspaceRegistry };
}

export function openNode(dir, ids) {
  const db = new DatabaseSync(join(dir, 'node.sqlite'));
  const service = new TaskService({ db, now });
  const journal = new TaskJournal(db);
  const tasks = new TaskCommands(journal, service);
  const sources = {
    assertAccess() {},
    readMessage: async id => id === message.messageId ? message : null,
    discover: async () => [target, ...ids().map(sessionId => ({ ...target, sessionId }))],
    matchesSnapshot: (messages, candidate) => {
      assert.deepEqual(messages, [message]);
      assert.deepEqual(candidate, candidate.sessionId ? { ...target, sessionId: candidate.sessionId } : target);
      return !candidate.sessionId || ids().includes(candidate.sessionId);
    },
  };
  const rpc = (method, args) => service.handle(scope, `bot/task/${method}`, args, sources);
  async function prepare() {
    const messageIds = [message.messageId];
    const { routes: [{ routeId }] } = await rpc('resolve', { messageIds });
    const { contextId } = await rpc('context/build', { messageIds, routeId, operationId: 'context' });
    const { taskId, previewId, digest } = await rpc('prepare', { contextId, routeId, actions: ['inspect'], operationId: 'prepare' });
    await rpc('confirm', { taskId, previewId, digest, decision: 'allow', operationId: 'confirm' });
    return taskId;
  }
  function original(kind) {
    const row = db.prepare(`SELECT data FROM task_records WHERE kind='command' AND json_extract(data,'$.command.kind')=?`).get(kind);
    const { command } = JSON.parse(row.data);
    const { taskId, commandId } = command;
    return { command, ref: { taskId, commandId, requestId: journal.status(command).requestId } };
  }
  return { db, tasks, journal, sources, prepare, original };
}

export async function openPair(dir, cut = () => {}, history = 'completed') {
  const external = controller(dir, cut, history);
  const rootDir = external.rootDir;
  const node = openNode(rootDir, external.ids);
  const idleAgents = new Map();
  function makeSession(id) {
    const states = { workingDirectory: rootDir, workingDirectoryHost: null, environment: null };
    return {
      id,
      header: { id, cwd: rootDir },
      inheritedEventCount: 0,
      get seq() { return external.events(id).length; },
      snapshotEvents: (offset = 0) => external.events(id).slice(offset),
      readonlyView() {
        return {
          getState: key => Object.hasOwn(states, key)
            ? { value: states[key], meta: { registered: true, error: false, seq: this.seq - 1 } } : undefined,
        };
      },
    };
  }
  function ensureIdleAgent(id) {
    // Only a session opened before prompt events existed is live in this process;
    // after a crash reopen, recorded events are read through persistence and sessionQuery.
    if (!external.ids().includes(id)) return undefined;
    if (idleAgents.has(id)) return idleAgents.get(id);
    if (external.events(id).length) return undefined;
    const session = makeSession(id);
    idleAgents.set(id, { id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] } });
    return idleAgents.get(id);
  }
  const sessionsProvider = () => ({
    get: id => ensureIdleAgent(id)?.session,
    async flush(session) { return ensureIdleAgent(session.id)?.session === session && !external.db.isTransaction; },
  });
  const hostContext = {
    get: name => ({
      sessions: sessionsProvider(),
      sandboxPolicy: { resolve: ({ session }) => ({ workspaceRoot: session?.header.cwd, sessionId: session?.id }) },
    })[name],
  };
  const sessionQuery = () => ({
    async observeSession(id) {
      if (!external.ids().includes(id)) throw new Error('absent');
      const s = makeSession(id);
      const count = external.events(id).length;
      return { source: 'prepared', header: s.header, cursor: count - 1, persistedEventCount: count, data: s.readonlyView(), [Symbol.dispose]() {} };
    },
  });
  const host = new CordisTaskHost({ dbPath: join(rootDir, 'host.sqlite'), hostId: target.hostId, now,
    host: hostContext,
    sessionQuery,
    sessions: sessionsProvider,
    agents: () => ({ get: ensureIdleAgent }),
    taskEnvironments: async () => new Map([['ws', { projectId: 'demo', versionFamily: '4.x',
      environmentRevision: 3, policyRevision: 7, identity: 'crash-test', actions: ['inspect'],
      current: path => path === rootDir, sessionReady: async id => external.ids().includes(id) }]]),
    sessionController: external.sessionController, sessionPersistence: external.sessionPersistence,
    workspaceRegistry: external.workspaceRegistry, controlPollAgeMs: () => 0,
    grant: (account, id) => account === scope.accountId && id === scope.nodeId ? target.grantEpoch : undefined });
  const recovery = await host.recover();
  const lookup = (command, requestId) => {
    assert.equal(node.journal.status(command).requestId, requestId);
    return host.run(command, undefined, true, node.sources.assertAccess, scope);
  };
  async function call(command, payload, statusOnly) {
    cut(command.kind, 'node-intent');
    if (!statusOnly) external.db.prepare('INSERT INTO writes VALUES (?,?)').run(command.kind, node.journal.status(command).requestId);
    const receipt = await host.run(command, payload, statusOnly, node.sources.assertAccess, scope);
    cut(command.kind, 'host-receipt');
    return receipt;
  }
  const send = taskId => node.tasks.send(scope, taskId, node.sources, call);
  const status = (ref, query = lookup) => node.tasks.status(scope, ref, node.sources, query);
  return { ...node, host, external, call, send, lookup, status, recovery,
    close() { host.close(); node.db.close(); external.db.close(); } };
}
