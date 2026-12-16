import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { TaskJournal } from '@dsh-mobile/protocol/task-journal';
import { TaskService } from '../lib/task-service.js';
import { TaskCommands } from '../lib/task-command.js';

export const scope = {
  platformId: 'p', nodeId: 'n', accountId: 'self', botId: 'bot', spaceId: 'space', threadId: 'topic', deviceId: 'phone',
  deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1
};
export function openQueue(path) {
  const db = new DatabaseSync(path);
  const clock = { now: 1000, online: true, allowed: true };
  const target = {
    hostId: 'host', projectId: 'project', workspaceId: 'ws', versionFamily: 'demo', sessionId: 'session', title: 'Test',
    registered: true, archived: false, online: true, environmentRevision: 1, catalogRevision: 1, grantEpoch: 1, policyRevision: 1,
    switchRevision: 1, enforceableActions: ['inspect'], connectorRevisions: {}, skillIds: [], running: false
  };
  const messages = new Map(['base', 'note', 'edit', 'next'].map(messageId => [messageId, {
    messageId, threadId: scope.threadId,
    spaceId: scope.spaceId, sourceRevision: 1, source: 'human', text: `测试原文 ${messageId}`
  }]));
  const matches = (items, host) => isDeepStrictEqual(host, target) && items.every(m => isDeepStrictEqual(messages.get(m.messageId), m));
  const sources = {
    assertAccess() { if (!clock.allowed) throw Error('revoked'); }, readMessage: async id => messages.get(id),
    matchesLocal: matches, matchesSnapshot: (items, host) => clock.online && matches(items, host),
    discover: async () => clock.online ? [target] : []
  };
  const service = new TaskService({ db, now: () => clock.now });
  const commands = new TaskCommands(new TaskJournal(db), service);
  const rpc = (method, args) => service.handle(scope, `bot/task/${method}`, args, sources);
  async function prepare(messageIds = ['base']) {
    const { routes: [{ routeId }] } = await rpc('resolve', { messageIds });
    const { contextId } = await rpc('context/build', { routeId, messageIds, operationId: 'build' });
    const { taskId, digest, previewId } = await rpc('prepare', { routeId, contextId, actions: ['inspect'], operationId: 'prepare' });
    const { revision } = await rpc('confirm', { taskId, digest, previewId, operationId: 'confirm', decision: 'allow' });
    clock.online = false;
    return { action: 'stage', taskId, taskRevision: revision, messageId: 'note', operationId: 'stage', expiresAt: 2000 };
  }
  const run = (args, actor = scope) => service.queue.handle(actor, args, sources);
  return { db, clock, sources, target, messages, commands, service, prepare, run };
}
if (['offline-demo', 'interrupt-stage'].includes(process.argv[2])) {
  const f = openQueue(process.argv[3]);
  const stage = await f.prepare();
  if (process.argv[2] === 'interrupt-stage') {
    console.log(JSON.stringify(stage));
    f.db.function('cut_stage', () => process.kill(process.pid, 'SIGKILL'));
    f.db.exec(`CREATE TEMP TRIGGER cut AFTER INSERT ON task_queue_facts BEGIN SELECT cut_stage(); END`);
  }
  const item = await f.run(stage);
  f.db.close();
  console.log(JSON.stringify(item));
}
