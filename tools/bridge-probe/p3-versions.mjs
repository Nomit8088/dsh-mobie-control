import assert from 'node:assert/strict';
import bridge from '../../packages/dsh-mobile-bridge/package.json' with { type: 'json' };

// Local fixtures must sort after the checked-out Bridge, including after a release bump.
assert.match(bridge.version, /^\d+\.\d+\.\d+$/);
const [major, minor, patch] = bridge.version.split('.').map(Number);
const next = offset => `${major}.${minor}.${patch + offset}`;
export const fixture = Object.freeze({
  base: bridge.version, upgrade: next(1), importFailure: next(2), applyFailure: next(3),
  downloadFailure: next(4), interrupted: next(5),
});
