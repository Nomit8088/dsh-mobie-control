import { BridgeError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash, negotiatedBind, type BindChannel, type BindProof, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';

const denied = (): never => { throw new BridgeError('permission/denied'); };
export type TaskAction = 'discuss' | 'inspect' | 'test' | 'writeCode' | 'publishMR';
export interface SkillIdentity {
  skillId: string; source: string; version: string; packageDigest: string; providerId: string;
  dependencyDigest: string; deliveryRevision: number; grantEpoch: number; entry: string;
}
export interface ExecutionPolicy {
  sessionId: string; requestId: string; grantId: string; scopeDigest: string;
  actions: readonly TaskAction[]; denied: readonly TaskAction[]; skills: readonly SkillIdentity[];
}

/** An adapter must attach the capability to the actual inbox object before scheduling it.
 * No adapter exists for ordinary controller.prompt: it cannot carry authenticated origin. */
export class TaskOrigin {
  private readonly bound = new WeakSet<object>();
  private readonly policy: ExecutionPolicy;
  private readonly recheck: () => void;
  constructor(policy: ExecutionPolicy, recheck: () => void) {
    this.policy = structuredClone(policy);
    this.recheck = recheck;
  }
  attach(inbox: object) { this.recheck(); this.bound.add(inbox); }
  private check(session: string, items: readonly object[]) {
    this.recheck();
    if (session !== this.policy.sessionId || !items.length || items.some(item => !this.bound.has(item))) denied();
  }
  beforeExpansion(session: string, items: readonly object[], resolved: SkillIdentity) {
    this.check(session, items);
    if (!this.policy.skills.some(skill => taskHash(skill) === taskHash(resolved))) denied();
  }
  beforeEffect(session: string, items: readonly object[], action: TaskAction) {
    this.check(session, items);
    if (!this.policy.actions.includes(action) || this.policy.denied.includes(action)) denied();
  }
  child(session: string, items: readonly object[], actions: readonly TaskAction[]) {
    this.check(session, items);
    for (const action of actions) this.beforeEffect(session, items, action);
    return new TaskOrigin({...this.policy, actions}, this.recheck);
  }
}

export interface HostCommandAdapter {
  // Must verify owner, lease, current revisions, actual workspace, full context and enforceability.
  // For digest-only status checks, payload is undefined and actor carries the verified scope.
  authorize(command: TaskCommand, payload: unknown, actor?: Readonly<Record<string, unknown>>): void;
  bind(command: TaskCommand, requestId: string, payload: unknown,
    decide?: (outcome: 'busy' | 'unverified' | 'creating') => boolean): Promise<string | null>;
  canRefuse?(command: TaskCommand, requestId: string): boolean | Promise<boolean>;
  submit(command: TaskCommand, requestId: string, payload: unknown, recheck: () => void): Promise<{accepted: true; sessionId: string} | {accepted: false; receipt: TaskReceipt}>;
  evidence(command: TaskCommand, requestId: string): Promise<TaskReceipt | undefined>;
}

export class HostCommands<C extends BindChannel | undefined = undefined> {
  private readonly channel?: C;
  private readonly journal: TaskJournal;
  private readonly host: HostCommandAdapter;
  constructor(journal: TaskJournal, host: HostCommandAdapter, channel?: C) {
    this.journal = journal; this.host = host; this.channel = channel;
  }

  run(command: TaskCommand, payload: unknown, statusOnly?: boolean, actor?: Readonly<Record<string, unknown>>):
    Promise<TaskReceipt | null | (C extends BindChannel ? BindProof : never)>;
  async run(command: TaskCommand, payload: unknown, statusOnly = false, actor?: Readonly<Record<string, unknown>>): Promise<TaskReceipt | BindProof | null> {
    const digestOnly = statusOnly && payload === undefined;
    if (digestOnly) {
      if (!actor || typeof actor !== 'object' || Array.isArray(actor)) denied();
    } else if (payload === undefined || taskHash(payload) !== command.payloadDigest) {
      denied();
    }
    const check = () => this.host.authorize(command, payload, actor);
    check();
    const channel = command.kind === 'bind' && this.host.canRefuse && negotiatedBind(this.channel) ? this.channel : undefined;
    const {fresh,receipt} = statusOnly ? {fresh:false,receipt:this.journal.status(command)} : this.journal.begin(command,undefined,
      channel ? {channel,payload,side:'host'} : undefined);
    if (!receipt) return null;
    const refusal = async () => {
      const proof = this.journal.bindDecisions.proof(command,receipt.requestId,channel);
      if (!proof) return null;
      const absent = await this.host.canRefuse?.(command,receipt.requestId);
      check();
      if (absent !== true || this.journal.status(command)?.phase !== 'unknown'
        || this.journal.bindDecisions.proof(command,receipt.requestId,channel)?.refusalDigest !== proof.refusalDigest) denied();
      return proof;
    };
    try {
      if (!fresh) {
        if (command.kind === 'bind' && receipt.phase === 'bound') return receipt;
        if (channel) {
          const proof = await refusal();
          if (proof) return proof;
        }
        const evidence = await this.host.evidence(command,receipt.requestId);
        if (evidence) this.journal.record(command,evidence);
      } else if (command.kind === 'bind') {
        check();
        let active = true;
        const decide = channel ? (outcome: 'busy' | 'unverified' | 'creating') => {
          if (!active) denied();
          check();
          return this.journal.bindDecisions.decide(command,receipt.requestId,outcome);
        } : undefined;
        let sessionId: string | null;
        try { sessionId = await this.host.bind(command,receipt.requestId,payload,decide); }
        finally { active = false; }
        if (sessionId === null) return await refusal();
        this.journal.record(command,{...receipt,sessionId,phase:'bound'});
      } else {
        check();
        const result = await this.host.submit(command,receipt.requestId,payload,check);
        if (result.accepted === true) this.journal.record(command,{...receipt,sessionId:result.sessionId,phase:'accepted'});
        else if (result.receipt.refusal) this.journal.record(command,result.receipt);
      }
    } catch {
      check();
      throw new BridgeError('operation/unknown');
    }
    check();
    return this.journal.status(command) ?? null;
  }
}

import { createHash } from 'node:crypto';
import { TASK_CONTEXT_MAX_PARTS, TASK_CONTEXT_PART_BYTES, type ContextManifest, type ContextPart } from '@dsh-mobile/protocol/task-journal';
/** Unpadded base64url length of one full part (65536 for 48 KiB). */
const PART_BASE64_CHARS = Math.ceil(TASK_CONTEXT_PART_BYTES * 4 / 3);

/** One short-lived buffer per authorized manifest. No unverified bytes reach the adapter. */
export class HostContext {
  private readonly chunks = new Map<number, Buffer>();
  private readonly manifest: ContextManifest;
  private readonly authorize: () => void;
  private readonly timer: NodeJS.Timeout;
  private closed = false;
  constructor(manifest: ContextManifest, authorize: () => void, ttlMs: number) {
    authorize();
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 300_000 || !Number.isSafeInteger(manifest.partCount)
      || manifest.partCount < 1 || manifest.partCount > TASK_CONTEXT_MAX_PARTS || !/^[a-f0-9]{64}$/.test(manifest.digest)) denied();
    this.manifest = {...manifest};
    const deadline = performance.now() + ttlMs;
    this.authorize = () => {
      if (this.closed || performance.now() >= deadline) { this.close(); denied(); }
      try { authorize(); } catch { this.close(); denied(); }
    };
    this.timer = setTimeout(() => this.close(), ttlMs).unref();
  }
  close() {
    clearTimeout(this.timer);
    this.closed = true;
    this.chunks.clear();
  }
  put(part: ContextPart) {
    this.authorize();
    const {partIndex,partDigest,data,...manifest} = part;
    if (taskHash(manifest) !== taskHash(this.manifest) || !Number.isSafeInteger(partIndex)
      || partIndex < 0 || partIndex >= manifest.partCount || typeof data !== 'string' || !data.length || data.length > PART_BASE64_CHARS) denied();
    const bytes = Buffer.from(data,'base64url');
    const prior = this.chunks.get(partIndex);
    if (bytes.toString('base64url') !== data || createHash('sha256').update(bytes).digest('hex') !== partDigest
      || (prior && !prior.equals(bytes))) denied();
    this.chunks.set(partIndex,bytes);
    const verified = this.chunks.size === manifest.partCount;
    if (verified) this.read();
    return {received:this.chunks.size,verified};
  }
  read(): unknown {
    this.authorize();
    if (this.chunks.size !== this.manifest.partCount) denied();
    const bytes = Buffer.concat(Array.from({length:this.manifest.partCount},(_,i) => this.chunks.get(i)!));
    if (createHash('sha256').update(bytes).digest('hex') !== this.manifest.digest) { this.close(); denied(); }
    const payload: unknown = JSON.parse(bytes.toString('utf8'));
    if (taskHash(payload) !== this.manifest.digest) denied();
    return payload;
  }
}
