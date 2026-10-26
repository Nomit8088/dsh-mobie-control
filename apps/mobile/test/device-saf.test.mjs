import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeDeviceKernel } from '../src/device/native-kernel.ts';

const tree = 'content://test.documents/tree/primary%3ADownload';
const path = `${tree}/${encodeURIComponent('中文 #1.txt')}`;
function fixture() {
  let rows = [
    { id: 'fs.list', v: 1, state: 'granted', granted: ['/app'] },
    { id: 'fs.read', v: 1, state: 'granted', granted: ['/app'] },
    { id: 'fs.write', v: 1, state: 'granted', granted: ['/app'] },
  ];
  const calls = [];
  const native = {
    devicePermissionStates: async () => structuredClone(rows),
    ensureDevicePermission: async () => true,
    deviceFsList: async (root, max) => { calls.push(['list', root, max]); return [{ name: '中文 #1.txt', path, kind: 'file', bytes: 7 }]; },
    deviceFsRead: async (...args) => { calls.push(['read', ...args]); return { data: 'YWJj', bytes: 3, eof: true }; },
    deviceFsWrite: async (...args) => { calls.push(['write', ...args]); return { bytes: 3 }; },
    deviceMediaRecent: async () => [],
    deviceCalendarUpcoming: async () => [],
  };
  return { native, calls, rows: () => rows, setRows: (value) => { rows = value; } };
}

test('SAF native list preserves the directly reusable encoded path', async () => {
  const f = fixture();
  const kernel = createNativeDeviceKernel(f.native);
  const [entry] = await kernel.fsList(tree, 20);
  assert.deepEqual(entry, { name: '中文 #1.txt', path, kind: 'file', bytes: 7 });
  assert.deepEqual(await kernel.fsRead(entry.path, 0, 3), { data: 'YWJj', bytes: 3, eof: true });
  assert.deepEqual(f.calls, [['list', tree, 20], ['read', path, 0, 3]]);
});

test('refresh immediately sees new persisted roots inside the previous TTL', async () => {
  const f = fixture();
  const kernel = createNativeDeviceKernel(f.native, { rootsTtlMs: 2000, now: () => 0 });
  await kernel.refreshFsRoots();
  f.setRows(f.rows().map((row) => ({ ...row, granted: [...row.granted, tree] })));
  await kernel.refreshFsRoots();
  assert.deepEqual(kernel.fsRoots(), ['/app', tree]);
});

test('each file operation refreshes roots even without clock progress', async () => {
  const f = fixture();
  const kernel = createNativeDeviceKernel(f.native, { rootsTtlMs: 2000, now: () => 0 });
  await kernel.refreshFsRoots();
  f.setRows(f.rows().map((row) => ({ ...row, granted: [tree] })));
  await kernel.fsList(tree, 20);
  assert.deepEqual(kernel.fsRoots(), [tree]);
  f.setRows(f.rows().map((row) => ({ ...row, granted: [] })));
  await kernel.fsRead(path, 0, 3);
  assert.deepEqual(kernel.fsRoots(), []);
  f.setRows([{ id: 'fs.write', v: 1, state: 'granted', granted: [tree] }]);
  await kernel.fsWrite(path, 'YWJj', true);
  assert.deepEqual(kernel.fsRoots(), [tree]);
});

test('platform roots retain operation-specific read and write permissions', async () => {
  const f = fixture();
  f.setRows([
    { id: 'fs.read', v: 1, state: 'granted', granted: [tree] },
    { id: 'fs.write', v: 1, state: 'granted', granted: ['/app'] },
  ]);
  const kernel = createNativeDeviceKernel(f.native);
  assert.deepEqual(await kernel.toolStates(), f.rows());
  assert.deepEqual(kernel.fsRoots(), [tree, '/app']);
});

test('revoked or denied platform roots disappear immediately', async () => {
  const f = fixture();
  f.setRows([{ id: 'fs.read', v: 1, state: 'granted', granted: [tree] }]);
  const kernel = createNativeDeviceKernel(f.native);
  await kernel.refreshFsRoots();
  assert.deepEqual(kernel.fsRoots(), [tree]);
  f.setRows([{ id: 'fs.read', v: 1, state: 'denied', granted: [tree] }]);
  await kernel.refreshFsRoots();
  assert.deepEqual(kernel.fsRoots(), []);
});

test('root refresh failures prevent calling the native file operation', async () => {
  const f = fixture();
  f.native.devicePermissionStates = async () => { throw new Error('provider unavailable'); };
  const kernel = createNativeDeviceKernel(f.native);
  await assert.rejects(kernel.fsRead(path, 0, 3), /provider unavailable/);
  await assert.rejects(kernel.fsWrite(path, 'YWJj', false), /provider unavailable/);
  assert.deepEqual(f.calls, []);
});
