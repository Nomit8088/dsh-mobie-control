import { mkdtempSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { platformCanonicalJson } from '@dsh-mobile/protocol';
import { configOwnerKey, configRpcId, DispatchConfigService } from '../../src/dispatch-config.ts';
import { FileService } from '../../src/files.ts';
import { sha256Hex } from '../../src/platform-http.ts';
import { SessionService } from '../../src/sessions.ts';
import { inspectOriginalFiles } from '../../src/work-original-files.ts';

/** Seed only the accepted dispatch and synthetic RC1 events. Inspection, file pinning and byte reads use production services. */
export function originalFileFixture(t, principal, instruction, entries,
  { sessionId = 'sess_a', dispatchId = 'dp_1', sendRequestId = `bot_${'1'.repeat(32)}`, attemptId = 'att_1' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'original-files-')));
  const service = new DispatchConfigService(root);
  t.after(() => {
    service.close();
    if (realpathSync(root) === root && basename(root).startsWith('original-files-')) rmSync(root, { recursive: true });
  });
  const { accountId = 'account', nodeId = 'node', botId = 'bot', hostId = 'host', grantEpoch = 1 } = principal;
  const payload = { accountId, nodeId, hostId, botId, botHostGrantEpoch: grantEpoch,
    route: 'ordinary', allowedMethods: ['dispatch/inspect'] };
  const scope = { accountId, nodeId, hostId, grantEpoch, configLease: { payload }, configScope: 'scope',
    connectionId: 'conn', workDetailClient: true, authorize() {} };
  const owner = configOwnerKey(scope, scope.configLease), rpcId = configRpcId(owner, 'ordinary', sendRequestId);
  const message = { id: 'message', role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text: instruction }] };
  const config = { provider: 'local', model: 'plain' };
  const workspace = { path: root, identity: 'environment', workspaceId: 'ws' };
  const db = new DatabaseSync(join(root, 'dispatch-config.sqlite'));
  try {
    db.prepare(`INSERT INTO dispatch_config_intents (owner,dispatch_id,phase,attempt_id,send_request_id,digest,rpc_id,
      workspace_id,environment_identity,session_id,first_seq,state,requested_json,text_digest,revision,updated_at)
      VALUES (?,?,'send',?,?,?,?,?,?,?,0,'accepted',?,?,4,?)`).run(owner, dispatchId, attemptId, sendRequestId,
      sha256Hex(dispatchId), rpcId, workspace.workspaceId, workspace.identity, sessionId,
      JSON.stringify({ ...config, effortMode: 'unsupported' }), sha256Hex(instruction), Date.now());
  } finally { db.close(); }
  const events = [];
  const event = (type, data) => events.push({ seq: events.length, type, time: Date.now(), data });
  event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] });
  event('turn/start', { turn: 1 });
  event('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  event('user/message', message);
  event('step/start', { turn: 1, step: 1 });
  event('request/header', { header: { config } });
  event('assistant/message', { turn: 1, step: 1 });
  event('tool/call', { turn: 1, step: 1, callId: 'present', name: 'present' });
  const seq = events.length;
  const files = entries.map(({ name }, index) => ({ seq, index, name }));
  event('deliverables/presented', { turn: 1, callId: 'present', files: entries.map(({ name, text }) => {
    const path = join(root, name);
    if (basename(path) !== name || relative(root, path) !== name) throw Error('Invalid fixture filename');
    writeFileSync(path, text, { flag: 'wx' });
    return { path };
  }) });
  event('tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'present', source: { kind: 'tool', callId: 'present' } } });
  event('turn/end', { turn: 1, reason: { kind: 'completed' } });
  const agent = { session: { id: sessionId, get seq() { return events.length; }, snapshotEvents: () => events.slice() },
    status: 'idle', inbox: { nextTurn: [], nextStep: [] } };
  const sessions = new SessionService({ async events({ throughSeq: cursor }) {
    return { cursor, hasMore: false, records: events.slice(0, cursor + 1).map(event => ({ type: 'event', event })) };
  } });
  const deps = { sessions, agent: id => id === sessionId ? agent : undefined, pending: () => false, flush: async () => true,
    authorize() {}, workspaces: { localSessionEnvironment: () => workspace, localWorkspaceEnvironment: () => workspace,
      workspaceIdFor: () => workspace.workspaceId, archivedSessionIds: () => [] } };
  const stat = async path => {
    const st = lstatSync(path);
    return { version: 'constant-provider-version', type: st.isFile() ? 'file' : 'other', size: st.size };
  };
  const fs = { resolve: async path => realpathSync(path), processPath: path => path, contains: (dir, path) => path.startsWith(dir + sep),
    stat, lstat: stat, readByteRange: async (path, { offset, length }) => readFileSync(path).subarray(offset, offset + length) };
  const fileService = new FileService({ fs, sessions, workspaceRoot: async () => root });
  const runId = sha256Hex(platformCanonicalJson([rpcId, message.id, 0])), revision = events.length;
  const args = { schemaVersion: 1, sessionId, dispatchId, attemptId, sendRequestId, runId, revision,
    instructionDigest: sha256Hex(instruction), purpose: 'duplicates' };
  const read = (request, authorizeRead = id => id === sessionId) => inspectOriginalFiles(scope, request, service, deps, fileService, authorizeRead);
  return { args, read, runId, revision, files, fs, root, agent, events, deps, scope };
}
