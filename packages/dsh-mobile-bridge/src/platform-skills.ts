import { isAbsolute } from 'node:path';
import type { ManagedSkill, SkillConsumerOptions } from '@dsh-mobile/protocol/skill-consumer';
import type { PlatformPlane } from './platform-plane.ts';
import { HostSkillSync, type SkillSyncOptions } from './platform-skill-sync.ts';
import type { BridgeContext } from './bridge.ts';

const provider = 'cetus-managed';
type Candidate = ReturnType<typeof candidate>;
type Lookup = { signal?: AbortSignal };
interface Registry {
  registerProvider(create: (control: { invalidate(): void; signal: AbortSignal }) => {
    name: string;
    list(options: Lookup): Promise<Candidate[]>;
    get(item: Candidate, options: Lookup): Promise<unknown>;
  }): () => void;
  snapshot(options: Lookup): Promise<{ complete: boolean; skills: Candidate[] }>;
  get(name: string, options: Lookup): Promise<(Candidate & { content: string }) | undefined>;
}

function candidate({ delivery, manifest }: ManagedSkill) {
  return { name: manifest.slug, description: manifest.description, source: provider, provider,
    invocation: { userInvocable: true, modelInvocable: manifest.modelInvocable },
    rank: Number.MAX_SAFE_INTEGER, locator: delivery.deliveryId };
}

/** All live agents in this DSH process must be idle, including queued prompts. */
export function hostIdle(ctx: Pick<BridgeContext, 'get'>): boolean | undefined {
  try {
    const agents = (ctx.get('agents') as { list(): unknown }).list();
    if (!Array.isArray(agents)) return;
    for (const agent of agents) {
      if (agent?.status === 'running') return false;
      if (agent?.status !== 'idle' || !Array.isArray(agent.inbox?.nextStep) || !Array.isArray(agent.inbox?.nextTurn)) return;
      if (agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return false;
    }
    return true;
  } catch { return; }
}

/** Never write a DSH search root. Only the registry which owns this provider may confirm discovery. */
export class HostSkillProvider {
  private readonly active = new Map<string, ManagedSkill>();
  private probe?: { signal: AbortSignal; skill: ManagedSkill };
  private registry?: Registry;
  private disposeProvider?: () => void;
  private control?: { invalidate(): void; signal: AbortSignal };
  private stopped = false;

  private readonly ctx: Pick<BridgeContext, 'get'>;
  private readonly allowed: (skill: ManagedSkill) => boolean;

  constructor(ctx: Pick<BridgeContext, 'get'>, allowed: (skill: ManagedSkill) => boolean) {
    this.ctx = ctx;
    this.allowed = allowed;
  }

  private current(skill: ManagedSkill, options: Lookup) {
    if (this.stopped || this.control?.signal.aborted || this.ctx.get('skills') !== this.registry) return false;
    if (this.probe?.skill === skill) return this.probe.signal === options.signal;
    return this.allowed(skill);
  }

  private bind() {
    const registry = this.ctx.get('skills') as Registry | undefined;
    if (typeof registry?.registerProvider !== 'function' || typeof registry.snapshot !== 'function'
      || typeof registry.get !== 'function' || this.stopped) return;
    if (this.registry === registry && this.control && !this.control.signal.aborted) return registry;
    this.disposeProvider?.();
    this.registry = registry;
    this.disposeProvider = registry.registerProvider(control => {
      this.control = control;
      return {
        name: provider,
        list: async options => Array.from(this.active.values()).filter(skill => this.current(skill, options)).map(candidate),
        get: async (item, options) => {
          const skill = this.active.get(item.name);
          if (!skill || item.locator !== skill.delivery.deliveryId || !this.current(skill, options)) return;
          return { ...candidate(skill), content: skill.body, resourceBase: { kind: 'directory', path: skill.directory } };
        },
      };
    });
    return registry;
  }

  async idle() {
    try { return this.bind() ? hostIdle(this.ctx) : undefined; } catch { return; }
  }

  async discover(skill: ManagedSkill) {
    const name = skill.manifest.slug;
    const existing = this.active.get(name);
    if ((existing && existing.delivery.skillId !== skill.delivery.skillId) || hostIdle(this.ctx) !== true) return false;
    const registry = this.bind();
    if (!registry || !this.control) return false;
    const signal = AbortSignal.timeout(5_000);
    this.probe = { signal, skill };
    this.active.set(name, skill);
    try {
      this.control.invalidate();
      const observation = await registry.snapshot({ signal });
      if (!observation.complete || !observation.skills.some(item => item.name === name && item.provider === provider)) return false;
      const loaded = await registry.get(name, { signal });
      return loaded?.provider === provider && loaded.name === name && loaded.content === skill.body
        && loaded.invocation.modelInvocable === skill.manifest.modelInvocable && loaded.invocation.userInvocable
        && this.ctx.get('skills') === registry && !this.control.signal.aborted && !this.stopped && hostIdle(this.ctx) === true;
    } finally {
      this.probe = undefined;
      this.control.invalidate();
    }
  }

  /** A removal stops exposing this exact skill at once. A same-name local entry is never touched. */
  retire(skill: ManagedSkill) {
    const current = this.active.get(skill.manifest.slug);
    if (current?.delivery.skillId === skill.delivery.skillId) this.active.delete(skill.manifest.slug);
    this.control?.invalidate();
  }

  async restore(previous: ManagedSkill | undefined, attempted: ManagedSkill) {
    if (this.active.get(attempted.manifest.slug) === attempted) this.active.delete(attempted.manifest.slug);
    if (previous && !this.stopped) this.active.set(previous.manifest.slug, previous);
    this.control?.invalidate();
  }

  invalidate() { this.control?.invalidate(); }

  stop() {
    this.stopped = true;
    this.active.clear();
    this.disposeProvider?.();
  }
}

/** Single flight independent of control polling. Shutdown revokes access before waiting for I/O. */
export interface HostSkillsOptions {
  /** Opt in to the editable copies and candidate uploads. Off keeps P1-E behavior. */
  edit?: boolean;
  log?: SkillSyncOptions['log'];
  /** Test timing only. */
  sync?: Pick<SkillSyncOptions, 'quietMs' | 'maxDelayMs' | 'now' | 'watch'>;
  scanMs?: number;
}

export function startHostSkills(ctx: Pick<BridgeContext, 'get'>, plane: Pick<PlatformPlane, 'skillChannel'>,
  root: string, warn: () => void, settings: HostSkillsOptions = {}) {
  if (!isAbsolute(root)) { warn(); return; }
  const channel = plane.skillChannel();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let flight: Promise<void> | undefined;
  let consumer: { sync(): Promise<unknown>; active(): readonly ManagedSkill[]; phase(id: string): string | undefined } | undefined;
  const provider = new HostSkillProvider(ctx, skill => !stopped && !!consumer?.active().some(current =>
    current.delivery.deliveryId === skill.delivery.deliveryId && current.delivery.treeDigest === skill.delivery.treeDigest));
  const options: SkillConsumerOptions = {
    ...channel, root, createRoot: false,
    authority: target => stopped ? undefined : channel.authority(target),
    available: (target, manifest) => !stopped && !!channel.authority(target)
      && manifest.requiredConnectors.every(id => id === 'dsh') && !manifest.resources.length,
    idle: () => provider.idle(),
    discover: skill => provider.discover(skill),
    restore: (previous, attempted) => provider.restore(previous, attempted),
    retire: skill => provider.retire(skill),
    // Old trees are deleted only while every agent of this process is idle. Other processes are not observed.
    quiet: async () => hostIdle(ctx),
  };
  const edits = settings.edit ? new HostSkillSync({ root, ...settings.sync,
    active: () => stopped ? [] : consumer?.active() ?? [],
    authorized: () => !stopped && channel.capabilities().length > 0,
    request: (method, data) => channel.upload(method, data),
    log: settings.log ?? (() => undefined) }) : undefined;
  async function poll() {
    if (stopped || !channel.capabilities().length) return;
    if (!consumer) {
      const { SkillConsumer } = await import('@dsh-mobile/protocol/skill-consumer');
      if (stopped) return;
      consumer = new SkillConsumer(options);
    }
    await consumer.sync();
    await edits?.sync();
  }
  function run() {
    clearTimeout(timer);
    flight ??= poll().catch(warn).finally(() => {
      flight = undefined;
      if (!stopped) {
        schedule(settings.scanMs ?? 30_000);
        provider.invalidate();
      }
    });
    return flight;
  }
  function schedule(delay: number) {
    timer = setTimeout(run, delay);
    timer.unref();
  }
  schedule(0);
  const stop = async () => {
    stopped = true;
    clearTimeout(timer);
    provider.stop();
    edits?.stop();
    await flight;
  };
  /** `sync` runs one pass now. `phase` and `edits` expose only redacted local state, never paths. */
  return Object.assign(stop, { sync: run, active: () => stopped ? [] : consumer?.active() ?? [],
    phase: (deliveryId: string) => consumer?.phase(deliveryId), edits: () => edits?.status(),
    /** Run only the edit scan, as a watch event or the periodic timer would. */
    scan: () => edits?.sync() });
}
