import { isMainThread } from 'node:worker_threads';
import { BotError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import type { TaskAuthority, TaskScope, TaskService, TaskSources } from './task-service.ts';

export type TaskStatusRef = Pick<TaskCommand, 'taskId' | 'commandId'> & Pick<TaskReceipt, 'requestId'>;
export type TaskLookup = (command: Readonly<TaskCommand>, requestId: string) => Promise<TaskReceipt | null>;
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

  /** Reconcile exactly one existing intent. Never adopt a binding or submit its first message. */
  async status(scope: TaskScope, ref: TaskStatusRef, sources: TaskSources, lookup: TaskLookup): Promise<TaskReceipt> {
    if (!isMainThread) throw new BotError('dsh/target-changed');
    const actor = structuredClone(scope);
    const key = {...ref};
    const {command,receipt,token,check} = await this.tasks.statusCommand(actor,key,sources);
    if (!token) {
      check();
      return receipt;
    }
    let result: TaskReceipt = {requestId:key.requestId,phase:'unknown'};
    await this.tasks.duringStatusCheck(actor,command,token,async () => {
      let reply: TaskReceipt | null;
      check();
      try { reply = await lookup({...command},key.requestId); }
      catch { sources.assertAccess(); throw new BotError('dsh/result-unknown'); }
      if (reply && reply.requestId !== key.requestId) throw new BotError('dsh/target-changed');
      if (!reply || reply.phase === 'unknown') return false;
      const saved = await this.tasks.recordStatus(actor,key,sources,token,structuredClone(reply));
      if (!saved) return false;
      result = saved;
      return true;
    });
    check();
    return result;
  }

  async send(scope: TaskScope, taskId: string, sources: TaskSources, call: TaskCall) {
    // Worker isolates cannot participate in the main thread's live query registry.
    if (!isMainThread) throw new BotError('dsh/target-changed');
    scope = structuredClone(scope);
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
    // Another writer can insert the same intent before BEGIN IMMEDIATE. Only a
    // new intent consumes first-write state. Existing ones share status fencing.
    let token: string | undefined;
    const {fresh,receipt} = this.journal.begin(command, () => {
      if (!this.journal.status(command)) token = this.tasks.checkCurrentGrant(scope,grant,command);
    });
    if (!fresh) {
      const ref = {taskId:command.taskId,commandId:command.commandId,requestId:receipt.requestId};
      const result = await this.status(scope,ref,sources,c => call(c,structuredClone(payload),true));
      // Explicit message retries expose the last durable progress on missing evidence.
      // A missing bind result must never authorize adoption or a new message.
      return result.phase === 'unknown' && kind === 'message' ? receipt : result;
    }
    if (!token) throw new BotError('dsh/target-changed');
    const result = await this.tasks.duringFirstCall(scope,grant,command,token,async () => {
      try { return await call({...command},structuredClone(payload),false); }
      catch { sources.assertAccess(); throw new BotError('dsh/result-unknown'); }
    });
    sources.assertAccess();
    return result;
  }
}
