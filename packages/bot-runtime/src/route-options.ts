import { randomUUID } from 'node:crypto';
import {
  BOT_ROUTE_DEFAULT_LIMIT, BotError, parseBotRouteListResponse,
  type BotRouteListArgs, type BotRouteOption, type BotRouteSelectArgs, type BotRouteSelectResponse,
} from '@dsh-mobile/protocol';
import type { ExecutionOption, ExecutionTargets } from './execution-target.ts';
import type { RouteChoice } from './engine/types.ts';
import { redactDshText } from './dsh-dispatch.ts';

const changed = () => new BotError('dsh/target-changed');
const label = (s: string) => redactDshText(s, 160).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();

function present(o: ExecutionOption): BotRouteOption {
  const workspace = label(o.workspaceName);
  return {
    optionId: randomUUID(), hostLabel: label(o.hostName),
    workspaceLabel: o.version && !workspace.includes(o.version) ? `${workspace} · ${label(o.version)}` : workspace,
    ...(o.sessionId ? { mode: 'continue', sessionLabel: `${label(o.sessionName ?? '')} · ${o.sessionId.slice(-8)}`.trim() }
      : { mode: 'new' }), available: true,
  };
}

/** A single live turn on its initiating socket. Only the original tool can consume a choice. */
export class RouteOptions {
  readonly intentId = randomUUID();
  readonly #options = new Map<string, { view: BotRouteOption; targetRef: string }>();
  readonly #pages = new Map<string, { offset: number; limit: number }>();
  readonly #operations = new Map<string, { key: string; response: Promise<BotRouteSelectResponse> }>();
  #resolve!: (choice?: RouteChoice) => void;
  readonly #ready = new Promise<RouteChoice | undefined>(resolve => { this.#resolve = resolve; });
  readonly #deadline = Date.now() + 60_000;
  #revision = 1;
  #closed = false;
  #selecting = false;
  #replaced = new AbortController();
  #latest?: RouteChoice;

  constructor(readonly threadId: string, readonly sourceMessageId: string, private readonly targets: ExecutionTargets,
    private readonly checkAccess: () => void, private readonly signal: AbortSignal) {
    const options = targets.options();
    const hosts = new Map<string, Set<string>>();
    const workspaces = new Map<string, Set<string>>();
    const workspaceKey = (o: ExecutionOption) => JSON.stringify([o.hostId, label(o.workspaceName)]);
    for (const o of options) {
      const host = label(o.hostName), workspace = workspaceKey(o);
      hosts.set(host, (hosts.get(host) ?? new Set()).add(o.hostId));
      workspaces.set(workspace, (workspaces.get(workspace) ?? new Set()).add(o.workspaceId));
    }
    const seen = new Set<string>();
    for (const option of options) {
      const view = present(option);
      const hostLabel = hosts.get(view.hostLabel)!.size > 1 ? `${view.hostLabel} · ${option.hostId.slice(-8)}` : view.hostLabel;
      const workspaceLabel = workspaces.get(workspaceKey(option))!.size > 1
        ? `${view.workspaceLabel} · ${option.workspaceId.slice(-8)}` : view.workspaceLabel;
      const key = JSON.stringify([hostLabel, workspaceLabel, view.mode, view.sessionLabel]);
      if (seen.has(key)) throw changed();
      seen.add(key);
      this.#options.set(view.optionId, { view: { ...view, hostLabel, workspaceLabel }, targetRef: option.targetRef });
    }
  }

  private get expiresAt() {
    return this.#revision === 1 ? Math.min(this.#deadline, this.targets.expiresAt) : this.targets.expiresAt;
  }

  private check() {
    if (this.#closed || this.signal.aborted || Date.now() >= this.expiresAt) throw changed();
    this.checkAccess();
    this.targets.assertCurrent();
  }

  async wait() {
    this.check();
    const expire = () => this.close();
    this.signal.addEventListener('abort', expire, { once: true });
    const timer = setTimeout(expire, this.expiresAt - Date.now());
    try {
      return await this.#ready;
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', expire);
    }
  }

  close() {
    this.#closed = true;
    this.#replaced.abort(changed());
    this.#resolve();
  }

  current(sourceMessageId: string) {
    if (sourceMessageId !== this.sourceMessageId || this.#closed || this.signal.aborted || Date.now() >= this.expiresAt) return {};
    this.check();
    return { intentId: this.intentId, revision: this.#revision, expiresAt: this.expiresAt };
  }

  list({ cursor, limit = BOT_ROUTE_DEFAULT_LIMIT }: BotRouteListArgs) {
    this.check();
    const page = cursor ? this.#pages.get(cursor) : { offset: 0, limit };
    if (!page || page.limit !== limit) throw changed();
    const end = page.offset + limit;
    const options = [...this.#options.values()].slice(page.offset, end).map(row => row.view);
    let nextCursor: string | undefined;
    if (end < this.#options.size) {
      nextCursor = [...this.#pages].find(([, p]) => p.offset === end && p.limit === limit)?.[0] ?? randomUUID();
      this.#pages.set(nextCursor, { offset: end, limit });
    }
    // The directory snapshot is complete even if it takes several UI pages to display it.
    const value = parseBotRouteListResponse({ revision: this.#revision, options, complete: true,
      ...(nextCursor && { nextCursor }), expiresAt: this.expiresAt });
    if (!value) throw changed();
    return value;
  }

  select(args: BotRouteSelectArgs) {
    this.check();
    const { optionId, expectedRevision, operationId } = args;
    const key = JSON.stringify([optionId, expectedRevision]);
    const prior = this.#operations.get(operationId);
    if (prior) {
      if (prior.key !== key) throw changed();
      return prior.response;
    }
    const option = this.#options.get(optionId);
    if (!option || this.#selecting || expectedRevision !== this.#revision || this.#operations.size >= 64) throw changed();
    this.#selecting = true;
    const response = this.verifySelection(option.targetRef);
    this.#operations.set(operationId, { key, response });
    return response;
  }

  private async verifySelection(targetRef: string) {
    try {
      await this.targets.verify(targetRef, true);
      this.check();
    } catch (error) {
      this.close();
      throw error;
    }
    const revision = ++this.#revision;
    const selectionRef = randomUUID();
    this.#pages.clear();
    const assertCurrent = () => {
      this.check();
      if (revision !== this.#revision || this.#selecting) throw changed();
    };
    this.#selecting = false;
    const previous = this.#replaced;
    this.#replaced = new AbortController();
    this.#latest = { targetRef, selectionRef, assertCurrent,
      newest: () => {
        if (this.#closed || this.signal.aborted || this.#revision === revision) return;
        this.#latest?.assertCurrent();
        return this.#latest;
      },
      changed: AbortSignal.any([this.#replaced.signal, this.signal, AbortSignal.timeout(Math.max(0, this.targets.expiresAt - Date.now()))]),
      claim: () => { assertCurrent(); this.#closed = true; } };
    previous.abort(changed());
    this.#resolve(this.#latest);
    return { intentId: this.intentId, revision, selectionRef, expiresAt: this.targets.expiresAt };
  }
}
