import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * C01 isolated two-session host fixture.
 * Mirrors the exact public contracts verified on disk in:
 * - dsh-agent/src/model-selection.ts (AgentModel & modelSelectionProjectionDefinition)
 * - dsh-agent-default-model/src/index.ts (saveSelection side effect)
 * - dsh-api-session-controller/src/commands.ts (selectModel calls saveSelection)
 * - dsh-api-session-controller/src/catalog.ts (buildModelCatalog via sessionController.modelCatalog)
 * - dsh-api-session-controller/src/history/controller.ts (non-activating projections)
 * - dsh-agent-loop/src/agent.ts (prepareRequest/buildRequest request/header sequence)
 *
 * Also documents that installed disk clean_modules in the local probe environment report
 * version 0.2.2-rc.4 while packages/dsh-mobile-bridge/package.json declares engines.dsh = 0.3.0-rc.4.
 */

function sameSelection(left, right) {
  return left === right || (left !== null && right !== null
    && left.provider === right.provider && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort);
}

function toSelection(provider, model, reasoningEffort) {
  return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}

function createTwoSessionHostFixture() {
  const defaultSaves = [];
  const defaultState = { provider: 'provider_a', model: 'model_default', reasoningEffort: 'medium' };
  const botModel = { provider: 'bot_provider', model: 'bot_chat_model', reasoningEffort: 'low' };
  const resolvedCalls = [];

  const catalogData = {
    default: { ...defaultState },
    routableProviders: ['provider_a', 'provider_b'],
    groups: [
      {
        id: 'provider_a',
        name: 'Shared Display Name',
        models: [
          {
            id: 'model_default',
            name: 'Default Model',
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
              ],
              defaultEffort: 'medium',
            },
          },
          {
            id: 'model_no_effort',
            name: 'No Effort Model',
          },
        ],
      },
      {
        id: 'provider_b',
        name: 'Shared Display Name',
        models: [
          {
            id: 'model_b',
            name: 'Model B',
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
              defaultEffort: 'low',
            },
          },
        ],
      },
    ],
    failures: [{ id: 'provider_broken', name: 'Broken Provider', message: 'SECRET upstream error' }],
  };

  function makeSession(id, initialSelection, { cold = false, migrationRequired = false } = {}) {
    const events = [];
    const proj = { lastUsed: null, pending: null };
    if (initialSelection) {
      events.push({ seq: 0, type: 'model/selection', data: { ...initialSelection } });
      proj.pending = { ...initialSelection };
    }
    const agent = {
      id,
      status: 'idle',
      cold,
      options: { ...defaultState },
      session: {
        id,
        get seq() { return events.length; },
        inheritedEventCount: 0,
        snapshotEvents: (start = 0) => structuredClone(events.slice(start)),
        append(type, data) {
          const event = { seq: events.length, type, data: structuredClone(data) };
          events.push(event);
          if (type === 'model/selection') {
            if (!sameSelection(proj.pending, data)) proj.pending = structuredClone(data);
          } else if (type === 'request/header') {
            const cfg = data.header.config;
            const omitted = data.header.adapterDefaults?.reasoningEffort === true;
            const lastUsed = toSelection(cfg.provider, cfg.model, omitted ? undefined : cfg.reasoningEffort);
            proj.lastUsed = lastUsed;
            if (sameSelection(proj.pending, lastUsed)) proj.pending = null;
          }
          return event;
        },
      },
      model: {
        current() {
          const recorded = proj.pending ?? proj.lastUsed;
          if (recorded !== null) return { ...recorded };
          return toSelection(agent.options.provider, agent.options.model, agent.options.reasoningEffort);
        },
        select(next) {
          const normalized = toSelection(next.provider, next.model, next.reasoningEffort);
          const recorded = proj.pending ?? proj.lastUsed;
          if (sameSelection(recorded, normalized)) return;
          agent.session.append('model/selection', normalized);
        },
      },
    };
    return { agent, events, proj, migrationRequired };
  }

  const sessionA = makeSession('sess_a', { provider: 'provider_a', model: 'model_default', reasoningEffort: 'medium' });
  const sessionB = makeSession('sess_b', { provider: 'provider_a', model: 'model_default', reasoningEffort: 'medium' });
  const sessionCold = makeSession('sess_cold', { provider: 'provider_b', model: 'model_b', reasoningEffort: 'low' }, { cold: true });
  const sessionMigr = makeSession('sess_migr', { provider: 'provider_a', model: 'model_default', reasoningEffort: 'medium' }, { cold: true, migrationRequired: true });
  const all = new Map([
    ['sess_a', sessionA],
    ['sess_b', sessionB],
    ['sess_cold', sessionCold],
    ['sess_migr', sessionMigr],
  ]);

  const ctx = {
    agentDefaultModel: {
      currentSelection: () => ({ ...defaultState }),
      async saveSelection(next) {
        defaultSaves.push(structuredClone(next));
        Object.assign(defaultState, next);
      },
    },
    llm: {
      async resolveCallConfig(config) {
        const group = catalogData.groups.find(g => g.id === config.provider);
        const model = group?.models.find(m => m.id === config.model);
        if (!model) throw new Error('MODEL_NOT_FOUND');
        if (!model.reasoning) {
          if (config.reasoningEffort !== undefined) throw new Error('UNSUPPORTED_REASONING_EFFORT');
          return { provider: config.provider, model: config.model };
        }
        const effective = config.reasoningEffort ?? model.reasoning.defaultEffort;
        if (effective !== undefined && !model.reasoning.efforts.some(e => e.id === effective)) {
          throw new Error('UNSUPPORTED_REASONING_EFFORT');
        }
        return { provider: config.provider, model: config.model, ...(effective !== undefined ? { reasoningEffort: effective } : {}) };
      },
    },
    sessionController: {
      async modelCatalog() { return structuredClone(catalogData); },
      async projections({ sessionId }) {
        const entry = all.get(sessionId);
        if (!entry) return null;
        if (entry.migrationRequired) {
          return {
            kind: 'migration-required',
            values: { modelSelection: { lastUsed: entry.proj.lastUsed, next: entry.proj.pending ?? entry.proj.lastUsed } },
          };
        }
        return {
          kind: 'sequenced',
          asOfSeq: entry.events.length - 1,
          values: {
            modelSelection: {
              lastUsed: entry.proj.lastUsed ? { ...entry.proj.lastUsed } : null,
              next: (entry.proj.pending ?? entry.proj.lastUsed) ? { ...(entry.proj.pending ?? entry.proj.lastUsed) } : null,
            },
            sessionListMetadata: { blank: false },
          },
        };
      },
      async resolveAgent(sessionId) {
        resolvedCalls.push(sessionId);
        const entry = all.get(sessionId);
        if (!entry) return { error: { code: 'session/not-found' } };
        entry.agent.cold = false;
        return { agent: entry.agent };
      },
      async selectModel(req) {
        const { agent } = await ctx.sessionController.resolveAgent(req.sessionId);
        const selected = await ctx.llm.resolveCallConfig(req);
        agent.model.select(toSelection(req.provider, req.model, req.reasoningEffort));
        await ctx.agentDefaultModel.saveSelection(selected);
        return { selected };
      },
    },
  };

  return { ctx, sessionA, sessionB, sessionCold, sessionMigr, defaultState, defaultSaves, botModel, resolvedCalls };
}

test('C01: local agent.model.select isolates session A from session B, host default, and Bot model', async () => {
  const host = createTwoSessionHostFixture();
  const beforeDefault = structuredClone(host.defaultState);
  const beforeB = host.sessionB.agent.model.current();
  const beforeBot = structuredClone(host.botModel);

  const selected = { provider: 'provider_b', model: 'model_b', reasoningEffort: 'high' };
  await host.ctx.llm.resolveCallConfig(selected);
  host.sessionA.agent.model.select(selected);

  assert.deepEqual(host.sessionA.agent.model.current(), selected);
  assert.deepEqual(host.sessionB.agent.model.current(), beforeB);
  assert.deepEqual(host.defaultState, beforeDefault);
  assert.deepEqual(host.defaultSaves, []);
  assert.deepEqual(host.botModel, beforeBot);

  // Simulate matching request/header: selection persists and retires pending into lastUsed.
  host.sessionA.agent.session.append('request/header', {
    header: { config: { ...selected } },
    reason: 'initial',
  });
  assert.deepEqual(host.sessionA.proj.pending, null);
  assert.deepEqual(host.sessionA.proj.lastUsed, selected);
  assert.deepEqual(host.sessionA.agent.model.current(), selected);

  // Same-value select writes zero new events.
  const seqBefore = host.sessionA.agent.session.seq;
  host.sessionA.agent.model.select(selected);
  assert.equal(host.sessionA.agent.session.seq, seqBefore);
});

test('C01: controller.selectModel mutates global default (proves why preview/dispatch must not call it)', async () => {
  const host = createTwoSessionHostFixture();
  await host.ctx.sessionController.selectModel({
    sessionId: 'sess_a',
    provider: 'provider_b',
    model: 'model_b',
    reasoningEffort: 'high',
  });
  assert.equal(host.defaultSaves.length, 1);
  assert.equal(host.defaultState.provider, 'provider_b');
  assert.equal(host.defaultState.model, 'model_b');
});

test('C01: non-activating projections never wake cold sessions and flag migration-required', async () => {
  const host = createTwoSessionHostFixture();
  const coldProj = await host.ctx.sessionController.projections({ sessionId: 'sess_cold' });
  assert.equal(coldProj.kind, 'sequenced');
  assert.deepEqual(coldProj.values.modelSelection.next, { provider: 'provider_b', model: 'model_b', reasoningEffort: 'low' });
  assert.equal(host.sessionCold.agent.cold, true);
  assert.deepEqual(host.resolvedCalls, []);

  const migrProj = await host.ctx.sessionController.projections({ sessionId: 'sess_migr' });
  assert.equal(migrProj.kind, 'migration-required');
  assert.equal(host.sessionMigr.agent.cold, true);
  assert.deepEqual(host.resolvedCalls, []);
});

test('C01: effort-unsupported and default-effort semantics keep adapter default omitted', async () => {
  const host = createTwoSessionHostFixture();
  // Unsupported effort rejects explicit reasoningEffort.
  await assert.rejects(
    () => host.ctx.llm.resolveCallConfig({ provider: 'provider_a', model: 'model_no_effort', reasoningEffort: 'low' }),
    /UNSUPPORTED_REASONING_EFFORT/,
  );
  const resolvedNoEffort = await host.ctx.llm.resolveCallConfig({ provider: 'provider_a', model: 'model_no_effort' });
  assert.deepEqual(resolvedNoEffort, { provider: 'provider_a', model: 'model_no_effort' });
  host.sessionA.agent.model.select(resolvedNoEffort);
  assert.equal('reasoningEffort' in host.sessionA.agent.model.current(), false);

  // Default effort: omit on select(), materialize on header with adapterDefaults.reasoningEffort = true.
  host.sessionA.agent.model.select({ provider: 'provider_a', model: 'model_default' });
  assert.equal('reasoningEffort' in host.sessionA.agent.model.current(), false);
  host.sessionA.agent.session.append('request/header', {
    header: {
      config: { provider: 'provider_a', model: 'model_default', reasoningEffort: 'medium' },
      adapterDefaults: { reasoningEffort: true },
    },
    reason: 'change',
  });
  assert.deepEqual(host.sessionA.proj.pending, null);
  assert.deepEqual(host.sessionA.proj.lastUsed, { provider: 'provider_a', model: 'model_default' });
});
