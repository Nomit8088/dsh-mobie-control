import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from './upload.mjs';

test('retired uploader rejects legacy writes without reading files or contacting the gateway', () => {
  const oldArguments = [
    ['--apk', 'missing.apk', '--overwrite'], ['--apk', 'missing.apk', '--stage-only'],
    ['--deactivate'], ['--remove', 'live.apk'], ['--status'],
  ];
  for (const args of oldArguments) {
    let message = '';
    const io = { stderr: { write: value => { message = value; } }, stdout: { write: assert.fail } };
    assert.equal(main([...args, '--admin-url', 'http://127.0.0.1:1', '--token', 'legacy-fixture'], io), 1);
    assert.match(message, /\/console\/releases/);
    assert.doesNotMatch(message, /legacy-fixture/);
  }
});

test('retired uploader help points to offline signing and the Web console', () => {
  let message = '';
  assert.equal(main(['--help'], { stderr: { write: assert.fail }, stdout: { write: value => { message = value; } } }), 0);
  assert.match(message, /publish\.mjs/);
  assert.match(message, /\/console\/releases/);
});
