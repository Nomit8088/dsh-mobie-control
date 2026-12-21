import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectBotDshTimelineRead } from '../src/platform-bots.ts';

test('Timeline read follows DSH dispatch grant and cannot enable unrelated task surfaces', () => {
  assert.equal(projectBotDshTimelineRead(true, true, true), true);
  assert.equal(projectBotDshTimelineRead(false, true, true), false);
  assert.equal(projectBotDshTimelineRead(true, false, true), false);
  assert.equal(projectBotDshTimelineRead(true, true, false), false);
});
