import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { inspect } from './m1-field.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const root = mkdtempSync(join(tmpdir(), 'm1-field-'));
after(() => {
  assert.equal(dirname(realpathSync(root)), realpathSync(tmpdir()));
  rmSync(root, { recursive: true, force: true });
});
const bridgeRoot = join(root, 'bridge');
const runningVersion = '0.4.0-rc.1';
function component(id, version) {
  const name = '@deepseek-ai/' + id;
  const dir = join(root, 'node_modules', name);
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
  writeFileSync(join(dir, 'lib/index.js'), 'throw Error("offline inspection only")');
}
component('cordis', '4.3.0');
component('dsh-session-persistence-jsonl', runningVersion);
mkdirSync(join(bridgeRoot, 'lib'), { recursive: true });
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: runningVersion }));
writeFileSync(join(bridgeRoot, 'package.json'), JSON.stringify({ name: '@dsh-mobile/bridge', engines: { dsh: runningVersion } }));
const loadedEntry = join(bridgeRoot, 'lib/index.js');
writeFileSync(loadedEntry, 'candidate');
writeFileSync(join(root, 'other.js'), 'candidate');
const expected = { bridgeRoot, dshRoot: root, entryHash: hash('candidate') };
for (const key of 'run owner device target project workspace session generation task command request message turn input authorization artifact'.split(' ')) expected[key] = hash(key);
const { run, command, turn } = expected;
const sample = { ...expected, loadedEntry, runningVersion, loadedHash: expected.entryHash, nodeVersion: '24.22.3', issued: 50, expires: 100,
  botReady: true, gatewayControlOnly: true, tailnetPinned: true, ownerVerified: true, deviceVerified: true, workspaceVerified: true,
  hostConditionalStop: true, hostInputProof: true, nativeBoundary: true, androidTransaction: true,
  events: 'confirmed accepted running disconnected restored completed presented'.split(' ').map((stage, i) => ({ stage, seq: i+1, run, command, turn })),
  submissions: 1, effects: 1, replays: 0, oldStopRejected: true, continuationUnaffected: true, descendantsExited: true, handlesClosed: true };

test('offline comparison never authorizes execution or prints private fields', () => {
  const report = inspect(expected, { ...sample, private: 'secret' }, 75);
  assert.deepEqual(report.blocked, []);
  assert.equal(report.authorized, false);
  assert.ok(!JSON.stringify(report).includes('secret'));
});
for (const [name, change] of Object.entries({
  'same content in wrong plugin': { loadedEntry: join(root, 'other.js') }, 'stale memory': { loadedHash: hash('old') },
  'old host': { runningVersion: '0.3.0-rc.4' }, 'old Node': { nodeVersion: '24.22.2' },
  'expired lease': { expires: 75 }, 'wrong device': { device: hash('other') }, 'repeat acceptance': { submissions: 2 },
  'missing count': { replays: undefined }, 'accepted only': { events: sample.events.slice(0,2) },
  'old event after restart': { events: sample.events.map(e => e.stage === 'restored' ? { ...e, turn: hash('old') } : e) },
  'open file after completion': { handlesClosed: false }, 'session cancel': { hostConditionalStop: false },
})) test(name, () => assert.equal(inspect(expected, { ...sample, ...change }, 75).verdict, 'blocked'));

test('offline M1 evidence rejects a stale installed JSONL module even with matching reported versions', () => {
  component('dsh-session-persistence-jsonl', '0.3.0-rc.4');
  assert.deepEqual(inspect(expected, sample, 75).blocked, ['host']);
});
