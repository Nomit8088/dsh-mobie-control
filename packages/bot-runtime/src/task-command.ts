import { isMainThread } from 'node:worker_threads';
import { BotError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash, negotiatedBind, BIND_REFUSAL_VERSION, type BindChannel, type BindProof, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import type { BotTaskQueueItemResponse, BotTaskQueueSubmitResponse } from '@dsh-mobile/protocol';
import type { TaskAuthority, TaskScope, TaskService, TaskSources, TaskViewContext } from './task-service.ts';
import { parseTaskQueueRequest, type QueueSources } from './task-queue.ts';
import { digest, requireTask } from './task-context.ts';

export type TaskStatusRef = Pick<TaskCommand, 'taskId' | 'commandId'> & Pick<TaskReceipt, 'requestId'>;
export type TaskResult = TaskReceipt & {readonly bindRefusal?: BindProof};
type ReportChannel = (channel: BindChannel) => void;
type Channel = {
  /** A pre-negotiated channel (synthetic injection). Real sockets use the invocation-local callback. */
  readonly bindChannel?: BindChannel;
  /** This client negotiates `task.bindRefusal/v1` on the connection it opens for this call. */
  readonly bindRefusal?: boolean;
};
const mayNegotiateBind = (client: Channel) => negotiatedBind(client.bindChannel) || client.bindRefusal === true;
export type TaskLookup = Channel & ((command: Readonly<TaskCommand>, requestId: string, expectedEpoch?: number, report?: ReportChannel) => Promise<TaskReceipt | BindProof | null>);
export type TaskCall = Channel & ((command: TaskCommand, payload: unknown, statusOnly: boolean, report?: ReportChannel) => Promise<TaskReceipt | BindProof | null>);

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

  /** Explicit reconnect check. Only a journal-backed predecessor can trigger a lookup. */
  async reviewQueued(scope: TaskScope, item: {taskId:string; itemId:string}, sources: QueueSources, lookup: TaskLookup) {
    const actor = structuredClone(scope);
    const request = {taskId:item.taskId,itemId:item.itemId,action:'review'} as const;
    const view = await this.tasks.queue.handle(actor,request,sources);
    if (!view.original) return view;
    await this.status(actor,{taskId:view.taskId,commandId:view.originalCommandId,requestId:view.original.requestId},sources,lookup);
    return this.tasks.queue.handle(actor,request,sources);
  }

  /**
   * `bot/task/queue/review`: reconnect check of one item. With a status-only lookup the predecessor is
   * reconciled first; without one (or for settled, stale or revoked items) the check stays node-local. Never sends.
   */
  async reviewQueuedRpc(scope: TaskScope, args: unknown, sources: QueueSources, viewCtx: TaskViewContext,
    lookup?: TaskLookup): Promise<BotTaskQueueItemResponse> {
    const actor = structuredClone(scope);
    const req = parseTaskQueueRequest('bot/task/queue/review', args);
    if (req.method !== 'bot/task/queue/review') throw new BotError('protocol/args-invalid');
    sources.assertAccess();
    const access = this.tasks.queueAccess(actor, req.method, req.taskId, viewCtx);
    const head = this.tasks.queue.head(access.owner, req.taskId, req.itemId);
    const online = lookup && !access.revoked && access.hostOnline !== false
      && (head.state === 'staged' || head.state === 'claimed') && head.anchor.taskRevision === access.taskRevision;
    if (!online) return this.tasks.queueRpc(actor, req.method, { taskId: req.taskId, itemId: req.itemId }, sources, viewCtx) as Promise<BotTaskQueueItemResponse>;
    return this.tasks.queueItemResponse(await this.reviewQueued(actor, { taskId: req.taskId, itemId: req.itemId }, sources, lookup));
  }

  /**
   * `bot/task/queue/submit`: review → require `confirm` → claim at `expectedRevision` → one atomic context
   * append consuming exactly that claim → the P3 send path. Resumable from a landed claim or consumed item;
   * a settled response is replayed verbatim for the same operation id.
   */
  async submitQueued(scope: TaskScope, args: unknown, sources: QueueSources, viewCtx: TaskViewContext,
    lookup: TaskLookup, call: TaskCall): Promise<BotTaskQueueSubmitResponse> {
    if (!isMainThread) throw new BotError('dsh/target-changed');
    const actor = structuredClone(scope);
    const req = parseTaskQueueRequest('bot/task/queue/submit', args);
    if (req.method !== 'bot/task/queue/submit') throw new BotError('protocol/args-invalid');
    const { operationId, taskId, itemId, expectedRevision } = req;
    sources.assertAccess();
    const hash = digest(['bot/task/queue/submit', taskId, itemId, expectedRevision]);
    const access = this.tasks.queueAccess(actor, req.method, taskId, viewCtx);
    const stored = this.tasks.queueSubmitted(actor, operationId);
    if (stored) {
      requireTask(stored.hash === hash, 'turn/request-id-conflict');
      return stored.response;
    }
    const { owner } = access;
    const claimRequest = { action: 'claim', taskId, itemId, expectedRevision, operationId } as const;
    const prior = this.tasks.queue.operation(owner, operationId);
    if (prior) requireTask(prior.itemId === itemId && prior.hash === digest([claimRequest, null]), 'turn/request-id-conflict');
    // A task that is no longer authorized never claims or sends; report the item as revoked.
    if (access.revoked) return this.tasks.queueSubmitResponse(await this.tasks.queue.handle(actor, { action: 'get', taskId, itemId }, sources, { revoked: true }));
    let claimRevision: number;
    if (prior) claimRevision = prior.revision;
    else {
      const head = this.tasks.queue.head(owner, taskId, itemId);
      requireTask(head.queueRevision === expectedRevision, 'dsh/target-changed');
      if (head.state === 'claimed') claimRevision = head.queueRevision;
      else if (head.state === 'submitted') claimRevision = head.queueRevision - 1;
      else {
        requireTask(head.state === 'staged', 'dsh/target-changed');
        const review = await this.reviewQueued(actor, { taskId, itemId }, sources, lookup);
        // Not runnable yet (verify-original, host-busy, earlier-item, expired …): report, never claim.
        if (review.state !== 'staged' || review.reason !== 'confirm') return this.tasks.queueSubmitResponse(review);
        requireTask(review.queueRevision === expectedRevision, 'dsh/target-changed');
        const claimed = await this.tasks.queue.handle(actor, claimRequest, sources);
        requireTask(claimed.state === 'claimed', 'dsh/target-changed');
        claimRevision = claimed.queueRevision;
      }
    }
    let head = this.tasks.queue.head(owner, taskId, itemId);
    if (head.state === 'claimed' && head.queueRevision === claimRevision) {
      await this.tasks.consumeQueued(actor, taskId, itemId, claimRevision, sources);
      head = this.tasks.queue.head(owner, taskId, itemId);
    }
    requireTask(head.state === 'submitted' && head.queueRevision === claimRevision + 1 && head.commandId, 'dsh/target-changed');
    let receipt: TaskReceipt | undefined;
    // send() only ever touches the task's current message command. Once a later append replaced the context
    // that consumed this item, the item is settled: report it without sending or borrowing another receipt.
    if (head.commandId === this.tasks.currentMessageCommandId(actor, taskId)) {
      try { receipt = await this.send(actor, taskId, sources, call); }
      catch (error) {
        // An unknown outcome keeps the P3 verifying state; the owner reconciles through bot/task/status.
        if (!(error instanceof BotError) || error.code !== 'dsh/result-unknown') throw error;
      }
    }
    sources.assertAccess();
    const response = this.tasks.queueSubmitResponse(this.tasks.queue.settled(owner, taskId, itemId), receipt);
    return this.tasks.saveQueueSubmitted(actor, operationId, hash, response, sources);
  }

  /** Reconcile exactly one existing intent. Never adopt a binding or submit its first message. */
  async status(scope: TaskScope, ref: TaskStatusRef, sources: TaskSources, lookup: TaskLookup): Promise<TaskResult> {
    if (!isMainThread) throw new BotError('dsh/target-changed');
    const actor = structuredClone(scope);
    const key = {...ref};
    const {command,receipt,token,check,grantEpoch} = await this.tasks.statusCommand(actor,key,sources);
    if (!token) {
      check();
      return receipt;
    }
    let result: TaskResult = {requestId:key.requestId,phase:'unknown'};
    let verifyFinal = check;
    await this.tasks.duringStatusCheck(actor,command,token,async () => {
      let reply: TaskReceipt | null;
      let channel = lookup.bindChannel;
      check();
      try {
        reply = command.kind === 'bind' && mayNegotiateBind(lookup)
          ? await lookup({...command},key.requestId,grantEpoch,c => { channel = c; })
          : await lookup({...command},key.requestId);
      }
      catch { sources.assertAccess(); throw new BotError('dsh/result-unknown'); }
      if (reply && reply.requestId !== key.requestId) throw new BotError('dsh/target-changed');
      if (!reply || reply.phase === 'unknown') return false;
      const saved = await this.tasks.recordStatus(actor,key,sources,token,structuredClone(reply),channel);
      if (!saved) return false;
      // A status lookup may release a claim. Validate the freshly pinned snapshot
      // used to record the receipt, including the host's updated running flag.
      result = saved.receipt;
      verifyFinal = saved.verifySnapshot;
      return true;
    });
    verifyFinal();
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
    const negotiate = kind === 'bind' && mayNegotiateBind(call);
    const {fresh,receipt} = this.journal.begin(command, () => {
      if (!this.journal.status(command)) token = this.tasks.checkCurrentGrant(scope,grant,command);
    },negotiate ? {nodeVersion: BIND_REFUSAL_VERSION, payload, side: 'node'} : undefined);
    if (!fresh) {
      const ref = {taskId:command.taskId,commandId:command.commandId,requestId:receipt.requestId};
      const retry = ((c: TaskCommand, _requestId: string, _expectedEpoch?: number, report?: ReportChannel) =>
        call(c,structuredClone(payload),true,report)) as TaskLookup;
      Object.defineProperty(retry,'bindChannel',{get:() => call.bindChannel,enumerable:true});
      Object.defineProperty(retry,'bindRefusal',{get:() => call.bindRefusal,enumerable:true});
      const result = await this.status(scope,ref,sources,retry);
      // Explicit message retries expose the last durable progress on missing evidence.
      // A missing bind result must never authorize adoption or a new message.
      return result.phase === 'unknown' && kind === 'message' ? receipt : result;
    }
    if (!token) throw new BotError('dsh/target-changed');
    let channel = call.bindChannel;
    const result = await this.tasks.duringFirstCall(scope,grant,command,token,async () => {
      try {
        const reply = await call({...command},structuredClone(payload),false,c => { channel = c; });
        sources.assertAccess();
        return reply;
      }
      catch { sources.assertAccess(); throw new BotError('dsh/result-unknown'); }
    },() => channel);
    sources.assertAccess();
    return result;
  }
}
