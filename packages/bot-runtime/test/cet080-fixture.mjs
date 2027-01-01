// W1 only: authenticated scope, immutable edition and source proof are provided by the test.
// No lookup by name, store, transport, tool registration or business execution.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import * as p from '@dsh-mobile/protocol';

const accountId = `acc_${'A'.repeat(22)}`;
export function access(botId = 'demo') {
  const threadId = p.botMainThreadId(botId, accountId);
  const offered = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_COORD_VIEW, p.BOT_CAP_COORD_TOPICS];
  const context = p.parseBotContextV1({
    schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, threadId, accountId, botId,
    nodeId: `bn_${'1'.repeat(32)}`, registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`, negotiatedCaps: offered,
    workLookup: true, dshDispatch: true, coordView: true, coordTopics: true, threadsSummary: { activeThreadId: threadId, totalCount: 2 },
    limits: Object.fromEntries(['maxFrameBytes','maxAttachmentBytes','maxAttachmentChunkBytes','maxDeliverableChunkBytes','confirmationTtlMs']
      .map(k => [k, p.BOT_DEFAULT_LIMITS[k]])), authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1, leaseExpiresAt: 2000, policyExpiresAt: 2000, selectedModel: null, modelCatalog: [],
    capabilityPacks: ['core'], activeTurn: null, pendingConfirmations: [],
  });
  return { context, offered, threadId, scene: 'managed-private', loginSessionId: 'login', connectionId: randomUUID(),
    spaceId: null, grantRevision: 1, generation: 1, allowed: true };
}

export function source(owner, label, overrides = {}) {
  const { accountId, botId, nodeId } = owner.context;
  const version = { nodeId, accountId, botId, spaceId: owner.spaceId, origin: owner.threadId, host: randomUUID(),
    object: randomUUID(), revision: 2, originalRequest: randomUUID(), attempt: randomUUID(), run: randomUUID(), fileVersion: 'v2', ...overrides };
  return { version, readable: true, audience: 'answer', proof: { version: structuredClone(version), observedAt: 1000,
    label, run: 'ended', goal: 'unverified', artifact: 'declared' } };
}

const unavailable = { outcome: 'unavailable', coverage: 'unknown' };
const clarify = { outcome: 'choose', coverage: 'unknown', prompt: '请重新选择要核对的对象。' };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requireValue(value) {
  if (!value) throw new p.BotError('protocol/args-invalid');
  return value;
}

// One fixture per connection. Only previously displayed positions can be selected across turns.
export function reader(owner) {
  const start = structuredClone(owner), requests = new Map(), lists = new Map(), targets = new Map(), cursors = new Map(), proofs = new Map();
  const retired = new Set();
  let live = owner, now = 1100, closed = false;
  function check(scope) {
    const status = p.checkBotWorkAccess(start, live, scope, now);
    if (status !== 'ok') throw new p.BotError(status === 'capability/unavailable' ? status : 'permission/denied');
  }
  function permitted(row, scope) {
    const v = row.version;
    return row.readable === true && v.accountId === start.context.accountId && v.botId === start.context.botId
      && v.nodeId === start.context.nodeId && v.spaceId === start.spaceId && p.isBotWorkThread(v.origin)
      && p.isOwnedBotThreadId(v.origin, v.botId, v.accountId) && (scope === 'visible' || v.origin === start.threadId)
      && Number.isSafeInteger(v.revision) && v.revision >= 0 && [v.object, v.host, v.originalRequest, v.attempt, v.run, v.fileVersion]
        .every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
  }
  function read(requestId, query, rows, { viewRef, ordinal, partial, more, ambiguous, snapshot = 1, kind = 'work', refs, model } = {}) {
    const { scope = 'current', cursor, targetRef, ...filter } = query;
    check(scope);
    const page = { requestId, scope, filter, targetRef, snapshot };
    if (cursor && !isDeepStrictEqual(cursors.get(cursor), page)) return unavailable;
    let selected = rows;
    if (viewRef || targetRef) {
      const list = lists.get(viewRef), target = targets.get(targetRef);
      const pinned = viewRef ? list?.versions[ordinal - 1] : target?.version;
      if (!pinned || (viewRef ? list.kind !== kind || list.scope !== scope : target.requestId !== requestId || target.scope !== scope)) return clarify;
      selected = rows.filter(row => isDeepStrictEqual(row.version, pinned));
      if (selected.length !== 1 || !permitted(selected[0], scope) || (filter.hint && filter.hint !== selected[0].proof.label)) return clarify;
    }
    const valid = selected.filter(row => permitted(row, scope) && isDeepStrictEqual(row.proof.version, row.version));
    if (!valid.length) return unavailable;
    const coverage = partial || more || valid.length !== selected.length ? 'partial' : 'complete';
    const appOnly = scope === 'visible' || valid.some(r => r.audience !== 'answer' || r.version.origin !== start.threadId);
    if (ambiguous && (valid.length < 2 || new Set(valid.map(x => x.proof.label.trim().normalize())).size !== valid.length)) return clarify;
    const items = valid.map(({ version, proof, audience }, i) => {
      const ref = refs?.[i].ref ?? randomUUID(), evidence = refs ? [...refs[i].evidence] : [randomUUID()];
      if (model && !appOnly) targets.set(ref, { requestId, scope, version: structuredClone(version) });
      const item = { ref, label: proof.label, observedAt: proof.observedAt, evidence, run: proof.run,
        goal: proof.goal, artifact: proof.artifact };
      if (!appOnly && audience === 'answer') proofs.set(evidence[0], { requestId, item: digest(item), proof: digest(proof) });
      return item;
    });
    const result = { outcome: ambiguous ? 'choose' : 'found', coverage, items };
    if (more && !ambiguous) {
      result.nextCursor = randomUUID();
      cursors.set(result.nextCursor, page);
    }
    return { result: requireValue(p.parseBotWorkVisibleResult(result)), versions: structuredClone(valid.map(r => r.version)), appOnly };
  }
  function display(requestId, data, scope, kind, phase, viewRef = randomUUID()) {
    const view = requireValue(p.parseBotWorkLookupResult({ schemaVersion: 1, threadId: start.threadId, requestId, seq: 1,
      viewRef, phase, ...(data.result ?? data) }));
    lists.set(viewRef, { versions: data.versions ?? [], scope, kind });
    return view;
  }
  return {
    update(next, time = now) {
      if (closed) return;
      live = next; now = time;
      if (p.checkBotWorkAccess(start, live, 'current', now) !== 'ok') {
        lists.clear(); targets.clear(); cursors.clear(); requests.clear(); proofs.clear(); live = null; closed = true;
      } else if (p.checkBotWorkAccess(start, live, 'visible', now) !== 'ok') {
        // A future grant cannot revive a previous display or turn. Keep only blocked request IDs.
        for (const map of [requests, lists, targets, cursors]) {
          for (const [key, entry] of map) if (entry.scope === 'visible') {
            if (map === requests) retired.add(key);
            map.delete(key);
          }
        }
      }
    },
    endTurn() { targets.clear(); cursors.clear(); proofs.clear(); },
    verifies(requestId, item, row) {
      check('current');
      const pinned = proofs.get(item.evidence[0]);
      return pinned?.requestId === requestId && pinned.item === digest(item) && pinned.proof === digest(row.proof)
        && permitted(row, 'current') && row.audience === 'answer' && isDeepStrictEqual(row.proof.version, row.version);
    },
    lookup(raw, rows, { kind = 'work', needsContext = false, partial = false, ambiguous = false } = {}) {
      const args = requireValue(p.parseBotWorkLookupArgs(raw));
      const { threadId, requestId, query } = args, scope = query.scope ?? 'current';
      check(scope);
      if (threadId !== start.threadId || retired.has(requestId)) throw new p.BotError('permission/denied');
      const old = requests.get(requestId), input = digest(args), state = digest({ rows, kind, partial, ambiguous });
      if (old) {
        requireValue(old.input === input);
        if (old.state !== state) throw new p.BotError('permission/denied');
      }
      const fallback = old?.fallback ?? (needsContext && !args.viewRef && !rows.length);
      const value = fallback ? { schemaVersion: 1, requestId, outcome: 'needs_context' }
        : display(requestId, read(requestId, query, rows, { ...args, kind, partial, ambiguous, refs: old?.refs }), scope, kind, partial ? 'partial' : 'final', old?.viewRef);
      const refs = value.items?.map(({ ref, evidence }) => ({ ref, evidence: [...evidence] }));
      requests.set(requestId, { input, state, fallback, refs, viewRef: value.viewRef, scope });
      return value;
    },
    [p.BOT_WORK_READ](requestId, raw, rows, show, options) {
      const query = requireValue(p.parseBotWorkReadArgs(raw));
      const data = read(requestId, query, rows, { ...options, model: true });
      if (data.appOnly) {
        const view = display(requestId, data, query.scope ?? 'current', 'work', 'final');
        if (!show?.({ t: 'bot/work/view', ...view }, start)) {
          lists.delete(view.viewRef);
          cursors.delete(view.nextCursor);
          return unavailable;
        }
        return { outcome: 'shown_in_app' };
      }
      return requireValue(p.parseBotWorkReadResult(data.result ?? data));
    },
  };
}
