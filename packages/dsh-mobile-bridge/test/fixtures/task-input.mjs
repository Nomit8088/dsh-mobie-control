import { createHash } from 'node:crypto';
import { TaskInputStagingStore } from '../../lib/task-input-staging.js';

export function inputFixture(directory, options = {}) {
  const store = new TaskInputStagingStore({ directory, ...options });
  const binding = { platformId: 'platform', accountId: 'account', nodeId: 'node', botId: 'bot', spaceId: 'space',
    deviceId: 'device', threadId: 'thread', hostId: 'host', workspaceId: 'workspace', sessionId: 'session', taskId: 'task',
    grantEpoch: 1, switchRevision: 1, accountEpoch: 1, deviceEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, bindingRevision: 1 };
  const query = { taskId: binding.taskId, bindingRevision: 1, commandId: 'cmd', requestId: 'req' };
  const body = Buffer.from('synthetic-input');
  const ref = { referenceId: 'ref', bytes: body.length, digest: createHash('sha256').update(body).digest('hex'), name: 'private-name.bin' };
  const chunk = { taskId: binding.taskId, bindingRevision: 1, referenceId: ref.referenceId, digest: ref.digest,
    bytes: body.length, offset: 0, data: body.toString('base64') };
  const authority = { recheck: () => binding, now: () => 10, reference: id => ({ ...ref, referenceId: id,
    destinationTaskId: binding.taskId, destinationBindingRevision: 1, spaceId: binding.spaceId, expiresAt: 1000 }) };
  function stage() {
    const { attachmentRef } = store.chunk(authority, chunk);
    return { ...query, attachments: [{ ...ref, attachmentRef }] };
  }
  function associate() {
    const input = stage();
    store.prepareCommand(authority, input);
    store.associateCommand(authority, input);
    return input;
  }
  return { store, binding, authority, chunk, query, ref, associate, stage };
}
