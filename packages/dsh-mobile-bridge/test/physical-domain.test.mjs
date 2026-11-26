import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { legacyDomainMatches, stableDomainId } from '../src/physical-domain.ts';

const stat = (dev, ino = 404863n, birthtimeNs = 1794994611404426149n) => ({ dev, ino, birthtimeNs });
const legacy = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

test('the stable identity ignores the mount id but not the inode or creation time', () => {
  assert.equal(stableDomainId(stat(0x100000en)), stableDomainId(stat(0x1000011n)));
  assert.notEqual(stableDomainId(stat(0x1000011n)), stableDomainId(stat(0x1000011n, 404864n)));
  assert.notEqual(stableDomainId(stat(0x1000011n)), stableDomainId(stat(0x1000011n, 404863n, 1794994611404426150n)));
});

test('legacy ids are matched across mount ids but only for the same directory', () => {
  const current = stat(0x1000011n);
  const before = legacy(['16777230', '404863', '1794994611404426149']);
  assert.equal(legacyDomainMatches(before, current), true);
  // A different inode, a different creation time, or a device outside the
  // mount-id block can never be adopted.
  assert.equal(legacyDomainMatches(legacy(['16777230', '404864', '1794994611404426149']), current), false);
  assert.equal(legacyDomainMatches(legacy(['16777230', '404863', '1794994611404426150']), current), false);
  assert.equal(legacyDomainMatches(legacy([String(0x1020011), '404863', '1794994611404426149']), current), false);
});

test('the catalog prefix keeps its own domain separation', () => {
  const current = stat(0x1000011n);
  const id = legacy(['/history', '16777230', '404863', '1794994611404426149']);
  assert.equal(legacyDomainMatches(id, current, ['/history']), true);
  assert.equal(legacyDomainMatches(id, current, ['/other']), false);
  assert.notEqual(stableDomainId(current, ['/history']), stableDomainId(current, ['/other']));
});
