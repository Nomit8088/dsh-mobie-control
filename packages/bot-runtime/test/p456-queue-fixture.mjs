// P4×P5 queue fixture: real TaskService/TaskCommands business entry points, synthetic sources and a
// synthetic host with call counters. No production adapter, network or real profile.
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { TaskJournal } from '@dsh-mobile/protocol/task-journal';
import { parseBotTaskEventItem } from '@dsh-mobile/protocol';
import { TaskService } from '../lib/task-service.js';
import { TaskCommands } from '../lib/task-command.js';

export const scope = {
  platformId: 'p', nodeId: 'n', accountId: 'self', botId: 'bot', spaceId: 'space', threadId: 'topic', deviceId: 'phone',
  deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
};
const human = id => ({ messageId: id, threadId: scope.threadId, spaceId: scope.spaceId, sourceRevision: 1, source: 'human', text: `测试原文 ${id}` });

export function openNode(path, { maxEventsPerTask } = {}) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  const clock = { now: 1000, online: true, allowed: true, hostAuthorized: true };
  const target = {
    hostId: 'host', projectId: 'project', workspaceId: 'ws', versionFamily: 'demo', sessionId: 'session', title: 'Test',
    registered: true, archived: false, online: true, environmentRevision: 1, catalogRevision: 1, grantEpoch: 1, policyRevision: 1,
    switchRevision: 1, enforceableActions: ['inspect'], connectorRevisions: {}, skillIds: [], running: false,
  };
  const messages = new Map(['base', 'note', 'edit', 'next', 'more', 'late'].map(id => [id, human(id)]));
  messages.set('reply', { ...human('reply'), replyTo: 'base' });
  messages.set('fix', { ...human('fix'), supersedes: 'base' });
  messages.set('answer', { ...human('answer'), replyTo: 'question', selectedIds: ['yes'] });
  messages.set('bot', { ...human('bot'), source: 'bot' });
  const matches = (items, host) => isDeepStrictEqual(host, target) && items.every(m => isDeepStrictEqual(messages.get(m.messageId), m));
  const sources = {
    assertAccess() { if (!clock.allowed) throw Object.assign(new Error('revoked'), { code: 'permission/denied' }); },
    readMessage: async id => messages.get(id) ?? null,
    matchesLocal: matches,
    matchesSnapshot: (items, host) => clock.online && matches(items, host),
    discover: async () => clock.online ? [structuredClone(target)] : [],
  };
  const service = new TaskService({ db, now: () => clock.now, ...(maxEventsPerTask ? { maxEventsPerTask } : {}) });
  const journal = new TaskJournal(db);
  const commands = new TaskCommands(journal, service);
  // Synthetic host. Every external call is counted; nothing is deduplicated by the fixture.
  const host = { sends: 0, statusCalls: 0, lookups: 0, phase: 'running', turn: '7', seq: 1, lost: false, loseSend: false, lookupPhase: 'completed' };
  // A command keeps the turn the host assigned on its first delivery.
  const turns = new Map();
  const turnOf = command => { if (!turns.has(command.commandId)) turns.set(command.commandId, host.turn); return turns.get(command.commandId); };
  const reply = (command, phase) => ({
    requestId: journal.status(command).requestId, phase, sessionId: 'session',
    ...(phase === 'running' || phase === 'completed' || phase === 'failed' ? { turnId: turnOf(command) } : {}),
    ...(phase === 'accepted' ? {} : { sourceSeq: host.seq++ }),
  });
  const call = async (command, _payload, statusOnly) => {
    if (statusOnly) host.statusCalls++; else host.sends++;
    if (host.lost || (!statusOnly && host.loseSend)) throw new Error('host lost');
    return reply(command, statusOnly ? host.lookupPhase : host.phase);
  };
  const lookup = async (command, requestId) => {
    host.lookups++;
    if (host.lost) throw new Error('host lost');
    const result = reply(command, host.lookupPhase);
    return { ...result, requestId };
  };
  const viewCtx = (queue = true) => ({
    tasksViewSupported: true, taskQueueSupported: queue, canExecute: true,
    resolveHost: id => clock.hostAuthorized && id === target.hostId ? { grantEpoch: 1, switchRevision: 1, online: clock.online } : null,
  });
  const rpc = (method, args, queue = true) => service.handle(scope, `bot/task/${method}`, args, sources, viewCtx(queue));
  /** Exactly the transport dispatch: review uses the status-only lookup only on the execute path. */
  const queue = (method, args, { execute = true } = {}) => {
    if (method === 'review') return commands.reviewQueuedRpc(scope, args, sources, viewCtx(), execute ? lookup : undefined);
    if (method === 'submit') return commands.submitQueued(scope, args, sources, viewCtx(), lookup, call);
    return service.queueRpc(scope, `bot/task/queue/${method}`, args, sources, viewCtx());
  };
  async function prepare(messageIds = ['base'], tag = '') {
    const { routes: [{ routeId }] } = await rpc('resolve', { messageIds });
    const { contextId } = await rpc('context/build', { routeId, messageIds, operationId: `build${tag}` });
    const { taskId, digest, previewId } = await rpc('prepare', { routeId, contextId, actions: ['inspect'], operationId: `prepare${tag}` });
    const { revision } = await rpc('confirm', { taskId, digest, previewId, operationId: `confirm${tag}`, decision: 'allow' });
    return { taskId, revision };
  }
  /** P3 explicit send of the current context (synthetic host replies with `host.phase`). */
  const send = taskId => commands.send(scope, taskId, sources, call);
  const events = async (taskId, afterSeq = 0, queueCap = true, limit = 50) => rpc('events', { taskId, afterSeq, limit }, queueCap);
  const allEvents = async (taskId, queueCap = true) => {
    const out = [];
    let afterSeq = 0;
    for (;;) {
      const page = await events(taskId, afterSeq, queueCap);
      out.push(...page.events);
      afterSeq = page.nextSeq;
      if (!page.hasMore) return out;
    }
  };
  const count = table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const queueEvents = taskId => db.prepare(`SELECT data FROM task_events WHERE task_id=? AND kind='queue_item_updated' ORDER BY seq`)
    .all(taskId).map(row => JSON.parse(row.data));
  const dedupeRows = () => db.prepare(`SELECT count(*) AS n FROM task_records WHERE kind='eventSource'`).get().n;
  return { db, clock, target, messages, sources, service, journal, commands, host, call, lookup, viewCtx, rpc, queue, prepare,
    send, events, allEvents, count, queueEvents, dedupeRows, parseEvent: parseBotTaskEventItem };
}

// Child modes for SIGKILL tests: the queue fact commits, then the process dies inside the next write.
if (['crash-project', 'crash-consume'].includes(process.argv[2])) {
  const mode = process.argv[2];
  const f = openNode(process.argv[3]);
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const staged = await f.queue('stage', { operationId: 'stage', taskId, expectedRevision: revision, messageId: 'note', expiresAt: 200000 });
  console.log(JSON.stringify({ taskId, revision, item: staged.item }));
  f.db.function('cut', () => process.kill(process.pid, 'SIGKILL'));
  if (mode === 'crash-project') {
    // Kill inside the projection transaction, after the edit fact committed.
    f.db.exec(`CREATE TEMP TRIGGER cut AFTER INSERT ON task_events BEGIN SELECT cut(); END`);
    await f.queue('edit', { operationId: 'edit', taskId, itemId: staged.item.itemId, expectedRevision: 1, messageId: 'edit' });
  } else {
    // Kill inside the consuming transaction: the claim committed, the context append does not.
    f.clock.online = true;
    f.db.exec(`CREATE TEMP TRIGGER cut AFTER INSERT ON task_queue_facts WHEN json_extract(NEW.data,'$.state')='submitted'
      BEGIN SELECT cut(); END`);
    await f.queue('submit', { operationId: 'submit', taskId, itemId: staged.item.itemId, expectedRevision: 1 });
  }
  console.log('unreachable');
}
