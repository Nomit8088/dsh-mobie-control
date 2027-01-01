import { BOT_TOOL_TRACE_MAX_EVENTS, BotError, isBotInternalTool, type BotToolTraceAvailable, type BotToolTraceEvent } from '@dsh-mobile/protocol';
import { z } from 'zod';
import type { BotToolMap } from '../capabilities/registry.ts';
import type { BotTurnUsageDetails } from './turn-usage.ts';

type Label = BotToolTraceEvent['label'];
type Status = NonNullable<BotToolTraceEvent['status']> | 'skipped';
const tokenFields = ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const;
type Usage = Partial<Record<typeof tokenFields[number], number>>;
const elapsed = (start: number, end: number) => Math.max(0, Math.floor(end - start));

export function serviceLabel(service: unknown): Label {
  switch (service) {
    case 'calendar': case '日历': return '日历查询';
    case 'gmail': case 'mail': case '邮件': case '邮箱': return '邮件查询';
    case 'drive': case '文件': return '文件查询';
    default: return '服务查询';
  }
}

export function toolLabel(name: string, approval = false): Label {
  if (name === 'bot_work_read') return '工作查询';
  if (name.startsWith('mcp_')) return approval ? '业务操作' : '服务查询';
  if (/^bot_(?:dsh_|computer_|resolve_execution_target)/.test(name)) {
    return /_(?:read|profile|observe|environments|personal|target)$/.test(name) ? '电脑查询' : '电脑操作';
  }
  if (approval || /_write$|^bot_(?:schedule_(?!list)|memory_(?:save|update|delete))/.test(name)) return '业务操作';
  if (name === 'bot_mail') return '邮件查询';
  if (name === 'bot_obsidian_read') return '文件查询';
  if (/^bot_(?:browser_|web_search|read_public_url)/.test(name)) return '网页查询';
  if (/^bot_(?:service_read|google_workspace)/.test(name)) return '服务查询';
  return '业务查询';
}

// Only the function is attached to Mastra's request context. No trace data enters a prompt or workflow.
export function observeModel<T extends object>(model: T, request: () => void, receipt?: (usage: unknown) => void): T {
  return new Proxy(model, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if ((key === 'doStream' || key === 'doGenerate') && typeof member === 'function') {
        return (...args: unknown[]) => {
          try { request(); } catch { /* A nonstandard tool schema must not block a model request. */ }
          const response = Reflect.apply(member, target, args);
          if (!receipt || key !== 'doStream') return response;
          // The provider can finish before a tool revokes access and prevents Mastra's step-finish.
          return Promise.resolve(response).then(result => {
            if (!(result.stream instanceof ReadableStream)) return result;
            let received = false;
            return { ...result, stream: result.stream.pipeThrough(new TransformStream({ transform(part, controller) {
              if (!received && part.type === 'finish') {
                received = true;
                receipt(part.usage);
              }
              controller.enqueue(part);
            } })) };
          });
        };
      }
      return typeof member === 'function' && key !== 'constructor' ? member.bind(target) : member;
    },
  });
}

/** One private turn. Reserve sequence numbers at dispatch, even when replies finish out of order. */
export class TurnTrace {
  private readonly events: BotToolTraceEvent[] = [];
  private readonly dispatches = new Map<string, (status: Status) => void>();
  private readonly steps: Usage[] = [];
  private total: Usage = {};
  private mounted = new Map<string, Label>();
  private requests = 0;
  private calls = 0;
  private truncated = false;
  private complete = false;
  discoveries = 0;

  constructor(private readonly now: () => number, private readonly startedAt: number, private readonly signal: AbortSignal) {}

  private push(kind: BotToolTraceEvent['kind'], label: Label) {
    if (this.events.length >= BOT_TOOL_TRACE_MAX_EVENTS) { this.truncated = true; return; }
    const event: BotToolTraceEvent = { seq: this.events.length + 1, step: Math.max(1, this.requests), kind, label };
    this.events.push(event);
    return event;
  }

  request(tools: BotToolMap, service?: (id: string) => Label | undefined) {
    if (this.complete) return;
    this.requests++;
    this.total = {};
    const next = new Map<string, Label>();
    for (const [name, tool] of Object.entries(tools)) {
      if (isBotInternalTool(name)) continue;
      const field = name === 'bot_google_workspace' && tool.inputSchema instanceof z.ZodObject && tool.inputSchema.shape.service;
      const label = field instanceof z.ZodLiteral ? serviceLabel(field.value)
        : service?.(name) ?? toolLabel(name, tool.requireApproval === true);
      next.set(name, label);
    }
    for (const [id, label] of this.mounted) if (next.get(id) !== label) this.push('remove', label);
    for (const [id, label] of next) if (this.mounted.get(id) !== label) this.push('add', label);
    this.mounted = next;
  }

  // The quota normalizer defaults missing input/output to zero. Only report observed fields here.
  usage(raw: unknown, usage: BotTurnUsageDetails | undefined, step = false) {
    const item: Usage = {};
    if (usage) {
      const source = raw as Record<string, unknown>;
      const zero = (...keys: string[]) => keys.some(k => source[k] === 0 || (source[k] as { total?: unknown } | null)?.total === 0);
      if (usage.inputTokens || zero('inputTokens', 'promptTokens', 'prompt_tokens', 'input_tokens')) item.inputTokens = usage.inputTokens;
      if (usage.outputTokens || zero('outputTokens', 'completionTokens', 'completion_tokens', 'output_tokens')) item.outputTokens = usage.outputTokens;
      if (usage.cachedInputTokens !== undefined) item.cachedInputTokens = usage.cachedInputTokens;
    }
    if (step) this.steps.push(item);
    else Object.assign(this.total, item);
  }

  begin(label: Label) {
    if (this.complete) return;
    this.calls++;
    const write = label === '电脑操作' || label === '业务操作';
    const event = this.push(write ? 'write' : 'read', label);
    const at = this.now();
    let finished = false;
    return (status: Status) => {
      if (this.complete || finished) return;
      finished = true;
      if (status === 'skipped') {
        this.calls--;
        if (event) this.events.splice(this.events.indexOf(event), 1);
        return;
      }
      if (!event) return;
      event.status = status;
      event.elapsedMs = elapsed(at, this.now());
    };
  }

  startDispatch(id: string) {
    const finish = this.begin('电脑操作');
    if (finish) this.dispatches.set(id, finish);
  }

  finishDispatch(id: string, status: 'ok' | 'unknown') {
    this.dispatches.get(id)?.(status);
    this.dispatches.delete(id);
  }

  async invoke<T>(label: Label, run: () => PromiseLike<T>, signal = this.signal): Promise<T> {
    const finish = this.begin(label);
    const write = label === '电脑操作' || label === '业务操作';
    try {
      const result = await run();
      const row = result as Record<string, unknown> | null;
      const details = row?.result as Record<string, unknown> | undefined;
      if (write && (row?.actionSkipped || row?.approvalRequired || details?.approvalRequired)) finish?.('skipped');
      else if (signal.aborted) finish?.(write ? 'unknown' : this.signal.aborted ? 'cancelled' : 'failed');
      else if (row?.unknown || row?.outcome === 'unknown') finish?.('unknown');
      else if (row?.error || row?.isError || row?.ok === false || details?.ok === false || details?.error
        || row?.status === 'failed' || row?.status === 'unavailable' || typeof row?.exitCode === 'number' && row.exitCode !== 0) finish?.('failed');
      else finish?.('ok');
      return result;
    } catch (error) {
      if (error instanceof BotError && ['permission/denied', 'protocol/args-invalid', 'capability/forbidden'].includes(error.code)) finish?.('skipped');
      else finish?.(write ? 'unknown' : this.signal.aborted || error instanceof BotError && error.code === 'turn/cancelled' ? 'cancelled' : 'failed');
      throw error;
    }
  }

  /** Observe selected service methods after tool validation. Keep class receivers and all other methods intact. */
  service<T extends object>(service: T, methods: Partial<Record<keyof T, Label>>): T {
    return new Proxy(service, {
      get: (target, key) => {
        const member: unknown = Reflect.get(target, key, target);
        if (typeof member !== 'function' || key === 'constructor') return member;
        const label = Object.hasOwn(methods, key) && methods[key as keyof T];
        if (!label) return member.bind(target);
        return (...args: unknown[]) => this.invoke(key === 'useGitlab' && args[3] ? '业务操作' : label,
          () => Reflect.apply(member, target, args));
      },
    });
  }

  snapshot(cancelled: boolean): BotToolTraceAvailable {
    this.complete = true;
    for (const [index, event] of this.events.entries()) {
      event.seq = index + 1;
      if (event.kind === 'read') event.status ??= cancelled ? 'cancelled' : 'failed';
      if (event.kind === 'write') event.status ??= 'unknown';
    }
    const result: BotToolTraceAvailable = { schemaVersion: 1, state: 'available', modelRequests: this.requests,
      discoveries: this.discoveries, businessCalls: this.calls, elapsedMs: elapsed(this.startedAt, this.now()),
      events: this.events, truncated: this.truncated };
    for (const key of tokenFields) {
      const value = this.total[key] ?? (this.steps.length && this.steps.length === this.requests && this.steps.every(s => s[key] !== undefined)
        ? this.steps.reduce((sum, s) => sum + s[key]!, 0) : undefined);
      if (value !== undefined && Number.isSafeInteger(value) && value >= 0) result[key] = value;
    }
    return result;
  }
}
