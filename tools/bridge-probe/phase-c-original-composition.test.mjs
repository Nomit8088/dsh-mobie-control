import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeRows } from './phase-c-original-composition.mjs';

test('counts enabled package declarations without returning configuration', () => {
  const label = '@deepseek-ai/dsh-session-persistence-jsonl';
  const actual = summarizeRows([
    { id: 'original', name: label },
    { id: 'additional', name: label, disabled: false },
    { id: 'disabled', name: label, disabled: true },
    { id: 'workspace', name: '@deepseek-ai/dsh-workspace', config: { root: 'private' } },
    { id: 'session-persistence-jsonl', name: 'other', config: { token: 'private' } },
  ]);
  assert.deepEqual(actual, { stockJsonl: 2, controller: 0, workspace: 1, projection: 0, scheduler: 0 });
});
