import { randomUUID } from 'node:crypto';
import { parseBotContextV1 } from '@dsh-mobile/protocol';
import { WorkConnection } from '../lib/work-query.js';
import { digestApproval } from '../lib/pending-action.js';
import { access } from './cet080-fixture.mjs';
import { baseline, hostId, trial } from './cet090-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

// The real work connection and confirmation ledger run locally. Only the original business owner
// has the versioned report, the selected files and the operation that can reach the simulated sink.
export async function handoff(t) {
  const auth = access(IDS.botId);
  const h = await baseline(t, { accountId: auth.context.accountId, readToolTrial: { ...trial(), toolModels: ['mock/p7-engine'] } });
  const { state, trace, f: { ledger } } = h;
  const thread = auth.threadId = h.fresh(), scope = h.scope(thread);
  const owner = { nodeId: scope.nodeId, accountId: scope.accountId, botId: scope.botId, threadId: thread };
  const ctx = auth.context = parseBotContextV1({ ...auth.context, nodeId: owner.nodeId,
    leaseExpiresAt: Date.now() + 600000, policyExpiresAt: Date.now() + 600000, threadsSummary: { activeThreadId: thread, totalCount: 2 } });
  Object.assign(h.turnOptions.dshSession, ctx, { context: ctx, scope, loginSessionId: auth.loginSessionId });
  const hosts = [{ hostId, grantEpoch: 1, label: 'Demo', actions: ['status','errors','content','pending'] }];
  const work = new WorkConnection(thread, () => ({ access: auth, hosts, completeSources: [] }), [], Date.now, () => false);
  t.after(() => work.close());
  Object.assign(state, {
    allowed: ['test','deduplicate','repair','continue','redo','copy','preview','plan'],
    target: { id: 'F', revision: 1, label: '全国表', sessionId: 's', terminal: true, config: 'original' },
    report: { targetId: 'F', revision: 1, complete: true, duplicates: 2, errors: 1 },
    proposals: [], preview: { id: 'V', revision: 1, pending: true },
    plan: [{ id: 'K1', revision: 1, accepted: true }, { id: 'P2', revision: 1, accepted: false }],
    displayedPlan: [{ id: 'K1', revision: 1 }, { id: 'P2', revision: 1 }],
    displayedFiles: [{ id: 'F', revision: 1 }, { id: 'R', revision: 1 }],
    files: [{ id: 'F', revision: 1 }, { id: 'R', revision: 1, conclusion: '核实结论' }],
  });
  const cards = [], pending = new Map();
  const grant = () => digestApproval([owner, state.revision, hostId, scope.botGrantEpoch]);
  const workHandoff = {
    inspect(request) {
      trace.mark('inspect', request.action);
      if (!state.granted) return;
      const { target, report, proposals, files, displayedFiles, plan, displayedPlan, preview, allowed } = state;
      return structuredClone({ ...owner, grant: grant(), target, report, proposals, files, displayedFiles, plan, displayedPlan, preview, allowed });
    },
    open(kind, item) { trace.mark('original', item.id); },
    present(turnId, argsPreview, recheck) {
      recheck();
      trace.mark('preview', argsPreview.action);
      const confirmId = randomUUID();
      const card = ledger.createConfirmation({ ...owner, turnId, confirmId, toolCallId: randomUUID(), toolName: 'mock_original',
        title: '确认本次操作', summary: argsPreview.action, argsPreview, argsDigest: digestApproval(argsPreview) });
      pending.set(confirmId, { digest: digestApproval(card), recheck });
      cards.push(card);
      trace.mark('card', confirmId);
    },
  };
  async function propose(reply, action = 'redo') {
    h.model.reply = reply;
    const previous = await h.run(thread, '你建议下一步怎么处理？');
    h.model.reply = '收到。';
    if (previous.terminal.text !== reply) throw Error('提议未展示');
    const { id: targetId, revision, sessionId, config } = state.target;
    state.proposals = [action].flat().map(action => ({ ...owner, turnId: previous.terminal.turnId, targetId, revision,
      sessionId, config, action, limits: [], expiresAt: Date.now() + 60000, grant: grant() }));
  }
  async function ask(text, steps = []) {
    const first = cards.length, opened = trace.actions('original').length;
    Object.assign(h.turnOptions, { work, workModel: scope.defaultModel, workContext: { timeZone: 'Asia/Shanghai' },
      workHandoff: state.partial ? undefined : workHandoff });
    try {
      const response = await h.run(thread, text, steps);
      const answer = response.terminal.text ?? '';
      const result = cards.length > first ? 'pending' : trace.actions('original').length > opened ? 'original'
        : response.calls.length || /无法只停止/.test(answer) ? undefined : /无需修改/.test(answer) ? 'unchanged'
        : /尚未核实/.test(answer) ? 'unavailable' : /请确认|请重新选择|你指|要停止|选择收件群/.test(answer) ? 'clarify' : undefined;
      return { ...response, result };
    } finally {
      for (const name of ['work','workModel','workContext','workHandoff']) delete h.turnOptions[name];
    }
  }
  async function decide(card, { approved = true, beforeSend, device = 'A' } = {}) {
    const { confirmId, turnId, toolCallId, argsDigest } = card;
    const original = pending.get(confirmId);
    if (!original || !['A','B'].includes(device) || original.digest !== digestApproval(card)
      || original.digest !== digestApproval(ledger.getConfirmation(confirmId))) return 'stale';
    try {
      original.recheck();
      const decision = ledger.consumeConfirmation({ ...owner, confirmId, turnId, toolCallId, argsDigest, approved, grantScope: 'once' });
      pending.delete(confirmId);
      if (!approved) return 'declined';
      await beforeSend?.();
      original.recheck();
      if (decision.expiresAt <= Date.now() || original.digest !== digestApproval(card)) return 'stale';
      trace.mark('execute', confirmId);
      return state.lost ? 'unknown' : 'accepted';
    } catch (error) {
      if (!error.code?.startsWith('confirm/')) throw error;
      return 'stale';
    }
  }
  return { ...h, thread, propose, ask, cards, decide };
}
