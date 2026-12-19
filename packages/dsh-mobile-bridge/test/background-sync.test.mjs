import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CAP_RESOURCES_V1 } from '@dsh-mobile/protocol';
import { HostSkillLibrary, startHostLibrary } from '../src/platform-skill-library.ts';

test('concurrent library sync callers leave only one periodic timer and stop cancels it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = t.mock.method(HostSkillLibrary.prototype, 'sync', async () => {});
  const stop = startHostLibrary({ skillChannel: () => ({}) }, {}, { log() {} });
  await Promise.all([stop.sync(), stop.sync(), stop.sync()]);
  await stop();
  const count = calls.mock.callCount();
  t.mock.timers.tick(30_000);
  assert.equal(calls.mock.callCount(), count);
});

test('one listing per group of stable folders, no fast offline loop, and revoked plans stop imports', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  const root = mkdtempSync(join(tmpdir(), 'bridge-background-'));
  const userRoot = join(root, 'user'), privateRoot = join(root, 'private');
  mkdirSync(userRoot);
  mkdirSync(privateRoot);
  let lists = 0, denied = false, offline = false;
  const channel = {
    kind: 'host', targetId: `h_${'1'.repeat(32)}`, accountId: () => `acc_${'A'.repeat(22)}`,
    capabilities: () => [CAP_RESOURCES_V1],
    async request() {
      if (offline) throw new Error('offline');
      if (denied) throw Object.assign(new Error('denied'), { code: 'permission/denied' });
      return { signedChanges: [], nextRevision: 0, resetRequired: false };
    },
    async library() {
      if (++lists > 1) throw new Error('offline');
      return { items: [] };
    },
  };
  const library = new HostSkillLibrary({ userRoot, privateRoot, channel, watch: () => ({ on() {}, close() {} }), log() {} });
  t.after(() => { library.stop(); rmSync(root, { recursive: true, force: true }); });
  assert.equal((await library.confirm((await library.takeoverPreview()).previewToken)).ok, true);
  for (const slug of ['alpha', 'beta']) {
    mkdirSync(join(userRoot, slug));
    writeFileSync(join(userRoot, slug, 'SKILL.md'), `---\nname: ${slug}\ndescription: Synthetic test skill\n---\n\nExample.\n`);
  }
  const sync = t.mock.method(library, 'sync');
  await library.sync();
  t.mock.timers.tick(2_000);
  assert.equal(sync.mock.callCount(), 2);
  await sync.mock.calls[1].result;
  assert.equal(lists, 2); // One takeover list, then one failed list for both candidates.
  t.mock.timers.tick(4_000);
  assert.equal(sync.mock.callCount(), 2);
  offline = true;
  await library.sync();
  assert.equal(lists, 2);
  offline = false;
  denied = true;
  await library.sync();
  assert.equal(library.status().revoked, true);
  assert.equal(lists, 2);
  denied = false;
  await library.sync();
  assert.equal(lists, 3);
});
