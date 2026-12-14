import { isMainThread } from 'node:worker_threads';
import { BotError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import type { TaskAuthority, TaskScope, TaskService, TaskSources } from './task-service.ts';

export type TaskCall = (command: TaskCommand, payload: unknown, statusOnly: boolean) => Promise<TaskReceipt | null>;

export function encodeTaskCommand(scope: TaskScope, grant: TaskAuthority, kind: TaskCommand['kind']) {
  try {
    const {platformId,accountId,nodeId,botId,spaceId} = scope;
    const {taskId,target,grantId,actions,contextId,contextDigest,bindingRevision,expiresAt} = grant;
    const payload = {scope,grantId,actions,contextId,contextDigest,expiresAt,target,
      ...(kind === 'message' ? { messages:grant.messages } : {})};
    const command: TaskCommand = {platformId,accountId,nodeId,botId,spaceId,hostId:target.hostId,taskId,kind,
      commandId:taskHash([taskId,kind,kind === 'message' ? contextId : 'initial']),revision:bindingRevision,payloadDigest:taskHash(payload)};
    return {command,payload};
  } catch {
    throw new BotError('protocol/args-invalid', '任务完整载荷超出编码限制或包含不支持的字段');
  }
}

// A newly allocated session may have any valid ID. Budget for the longest one before creation.
export function preflightMessage(scope: TaskScope, grant: TaskAuthority) {
  if (!grant.target.sessionId) {
    encodeTaskCommand(scope,grant,'bind');
    grant = {...grant,target:{...grant.target,sessionId:'s'.repeat(256)}};
  }
  encodeTaskCommand(scope,grant,'message');
}

/** No background delivery or retries. Re-entering a recorded command can only request status. */
export class TaskCommands {
  private readonly journal: TaskJournal;
  private readonly tasks: TaskService;
  constructor(journal: TaskJournal, tasks: TaskService) { this.journal = journal; this.tasks = tasks; }

  async send(scope: TaskScope, taskId: string, sources: TaskSources, call: TaskCall) {
    // Worker isolates cannot participate in the main thread's live query registry.
    if (!isMainThread) throw new BotError('dsh/target-changed');
    let grant = await this.tasks.authorized(scope,taskId,sources);
    if (!grant.target.sessionId) {
      const binding = await this.command(scope,grant,'bind',sources,call);
      if (binding.phase !== 'bound' || !binding.sessionId) return binding;
      grant = await this.tasks.recordBinding(scope,grant,binding.sessionId,sources);
    }
    if (!grant.target.sessionId) throw new BotError('dsh/target-changed');
    return this.command(scope,grant,'message',sources,call);
  }

  private async command(scope: TaskScope, grant: TaskAuthority, kind: TaskCommand['kind'], sources: TaskSources, call: TaskCall) {
    const {command,payload} = encodeTaskCommand(scope,grant,kind);
    sources.assertAccess();
    let token: string | undefined;
    const {fresh,receipt} = this.journal.begin(command, () => {
      token = this.tasks.checkCurrentGrant(scope,grant,command);
    });
    if (receipt.phase === 'bound') return receipt;
    const exchange = async () => {
      let response: TaskReceipt | null;
      try { response = await call(command,payload,!fresh); }
      catch { sources.assertAccess(); throw new BotError('dsh/result-unknown'); }
      if (!response || response.phase === 'unknown') return;
      if (kind === 'message' && response.sessionId !== grant.target.sessionId) throw new BotError('dsh/target-changed');
      const saved = this.journal.record(command,response);
      // A stale reply ignored by the journal cannot complete an interrupted check.
      return saved.phase === response.phase && saved.sourceSeq === response.sourceSeq;
    };
    if (token) await this.tasks.duringStatusCheck(scope,command,token,exchange);
    else await exchange();
    sources.assertAccess();
    return this.journal.status(command)!;
  }
}
