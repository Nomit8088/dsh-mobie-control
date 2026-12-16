import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeKnowledge } from '../lib/knowledge-scope.js';

import { fixture } from './knowledge-scope-fixture.mjs';

test('scope denies legacy, ambiguous, foreign or disabled resources before use', () => {
  for (const patch of [{nodeId:'other'}, {platformId:'other'}, {accountId:'another'}, {botId:'x'}, {spaceId:'other'}, {spaceId:''},
    {libraryId:'b'}, {connectionId:''}, {connectionRevision:0}, {policyRevision:NaN},
    {enabled:false}, {connected:false}, {actions:['sync']}, {actions:'read'}]) {
    const {current,binding} = fixture();
    Object.assign(binding, patch);
    assert.throws(() => authorizeKnowledge(current, 'a', 'obsidian', 'read'), /scope\/denied/);
  }
  for (const patch of [{capability:undefined}, {private:false}, {connectors:false}, {scopeRevision:0}]) {
    const {current,session} = fixture();
    Object.assign(session, patch);
    assert.throws(() => authorizeKnowledge(current, 'a', 'obsidian', 'read'));
  }
  const {current,session,binding} = fixture();
  assert.throws(() => authorizeKnowledge(current, 'a', 'obsidian', 'write'));
  assert.throws(() => authorizeKnowledge(current, 'a', 'notion', 'read'));
  session.bindings.push({...binding});
  assert.throws(() => authorizeKnowledge(current, 'a', 'obsidian', 'read'));
});

test('in-place revision changes invalidate old tools even after a new grant', () => {
  for (const key of ['threadId','scopeRevision','sessionId','connectionRevision','policyRevision','bindingRevision','connectionId']) {
    const {current,session,binding} = fixture('notion');
    const grant = authorizeKnowledge(current, 'a', 'notion', 'write');
    grant.check();
    const target = key in binding ? binding : session;
    target[key] += 1;
    assert.throws(grant.check, /scope\/denied/);
  }
});
