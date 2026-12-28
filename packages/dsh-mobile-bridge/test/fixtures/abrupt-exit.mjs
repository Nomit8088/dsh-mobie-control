import assert from 'node:assert/strict';

// Only accept the platform's termination result after the child reached the exact fault point.
export function assertAbruptExit(child, point) {
  assert.ifError(child.error);
  const detail = child.stderr.toString();
  assert.equal(child.stdout.toString(), point, detail);
  if (process.platform === 'win32') assert.deepEqual([child.status, child.signal], [1, null], detail);
  else assert.equal(child.signal, 'SIGKILL', detail);
}
