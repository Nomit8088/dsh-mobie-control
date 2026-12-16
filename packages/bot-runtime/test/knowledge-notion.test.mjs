import assert from 'node:assert/strict';
import test from 'node:test';
import { KnowledgeNotion } from '../lib/knowledge-notion.js';

function fixture() {
  const flags = { read: true, write: true, manage: true, now: 1, revision: 1 };
  const items = new Map();
  function add(id, parentId, kind, value) {
    items.set(id, { id, parentId, kind, value, readable: true, writable: true, truncated: false });
  }
  add('a', null, 'page', 'Root');
  add('b', null, 'page', 'Root');
  add('c', 'a', 'page', 'Note');
  add('d', 'b', 'page', 'Note');
  add('one', 'c', 'text', 'First');
  add('two', 'one', 'text', 'Nested');
  add('three', 'c', 'text', 'Last');
  add('other', null, 'page', 'PRIVATE');
  const calls = { exchange: 0, inspect: [], children: [], create: [] };
  const api = {
    async exchange(code) {
      calls.exchange++;
      assert.equal(code, 'fake-code');
      return { token: 'fake-token', expiresAt: flags.now + 600_000 };
    },
    async revision(token) {
      assert.equal(token, 'fake-token');
      return String(flags.revision);
    },
    async inspect(token, id) {
      calls.inspect.push(id);
      return { ...items.get(id) };
    },
    async children(token, parent, cursor) {
      calls.children.push([parent, cursor]);
      const ids = [...items.values()].filter(item => item.parentId === parent).map(item => item.id);
      const start = Number(cursor ?? 0);
      return { ids: ids.slice(start, start + 1), nextCursor: start + 1 < ids.length ? String(start + 1) : null, truncated: false };
    },
    async create(token, draft, revision) {
      assert.equal(revision, String(flags.revision));
      calls.create.push(draft);
      add('new', draft.parentId, 'page', draft.title);
      draft.text.split('\n').forEach((line, index) => add(`new-${index}`, 'new', 'text', line));
      flags.revision++;
      return { id: 'new' };
    },
  };
  const grant = action => () => { if (!flags[action]) throw new Error('scope/denied'); };
  const client = new KnowledgeNotion({ upstream: api, manage: grant('manage'), read: grant('read'), write: grant('write'), now: () => flags.now });
  async function connect(roots = ['a', 'b']) {
    await client.completeAuthorization(client.beginAuthorization(), 'fake-code');
    if (roots.length) await client.selectRoots(roots);
  }
  return { api, items, flags, calls, client, connect, add };
}

test('no tools or upstream reads before connection, root selection or after expiry', async () => {
  const { client, connect, flags, calls } = fixture();
  assert.equal(client.ready, false);
  await assert.rejects(client.search(''), /disconnected/);
  await connect([]);
  assert.equal(client.ready, false);
  await assert.rejects(client.readPage('c'), /select-roots/);
  assert.deepEqual(calls.inspect, []);
  await client.selectRoots(['a']);
  assert.equal(client.ready, true);
  await client.selectRoots([]);
  assert.equal(client.ready, false);
  await client.selectRoots(['a']);
  flags.now += 600_000;
  assert.equal(client.ready, false);
  await assert.rejects(client.search(''), /disconnected/);
});

test('root selection requires read as well as manage before and during upstream calls', async () => {
  const { client, connect, flags, api, calls } = fixture();
  await connect([]);
  let revisions = 0;
  api.revision = async () => {
    revisions++;
    flags.read = false;
    return '1';
  };
  flags.read = false;
  await assert.rejects(client.selectRoots(['a']), /scope\/denied/);
  assert.equal(revisions, 0);
  flags.read = true;
  await assert.rejects(client.selectRoots(['a']), /scope\/denied/);
  assert.equal(revisions, 1);
  assert.deepEqual(calls.inspect, []);
  flags.read = true;
  assert.equal(client.ready, false);
});

test('callback is local, single-use, time limited and invalidated in flight', async () => {
  const { client, calls, flags } = fixture();
  const state = client.beginAuthorization();
  await assert.rejects(client.completeAuthorization(fixture().client.beginAuthorization(), 'fake-code'), /callback/);
  flags.now += 300_000;
  await assert.rejects(client.completeAuthorization(state, 'fake-code'), /callback/);
  assert.equal(calls.exchange, 0);
  const second = client.beginAuthorization();
  const pending = client.completeAuthorization(second, 'fake-code');
  client.disconnect();
  await assert.rejects(pending, /callback/);
  await assert.rejects(client.completeAuthorization(second, 'fake-code'), /callback/);
  assert.equal(calls.exchange, 1);
  const third = client.beginAuthorization();
  await client.completeAuthorization(third, 'fake-code');
  await assert.rejects(client.completeAuthorization(third, 'fake-code'), /callback/);
  assert.equal(calls.exchange, 2);
  assert.equal(JSON.stringify(client), '{}');
});

test('same-name roots and pages, overlapping selection, pagination and nested text', async () => {
  const { client, connect, calls } = fixture();
  await connect(['a', 'b', 'c', 'a']);
  assert.deepEqual(await client.search('note'), [{ id: 'c', title: 'Note' }, { id: 'd', title: 'Note' }]);
  assert.deepEqual(await client.readPage('c'), { id: 'c', title: 'Note', text: 'First\nNested\nLast' });
  assert.ok(calls.children.some(([id, cursor]) => id === 'c' && cursor === '1'));
  assert.equal(calls.inspect.includes('other'), false);
  assert.deepEqual(await client.search('Nested'), []);
});

test('never use old results after moves, unprovable ancestry, grant loss or disconnect', async () => {
  const { client, connect, items, flags } = fixture();
  await connect();
  await client.readPage('c');
  for (const parent of ['other', null, 'missing', 'one']) {
    items.get('c').parentId = parent;
    await assert.rejects(client.readPage('c'), /^Error: notion\/denied$/);
  }
  items.get('c').parentId = 'a';
  for (const id of ['a', 'c', 'two']) {
    items.get(id).readable = false;
    await assert.rejects(client.readPage('c'), /denied/);
    items.get(id).readable = true;
  }
  flags.read = false;
  assert.equal(client.ready, false);
  await assert.rejects(client.search(''), /scope\/denied/);
  flags.read = true;
  client.disconnect();
  assert.equal(client.ready, false);
  await assert.rejects(client.readPage('c'), /disconnected/);
});

for (const kind of ['link', 'attachment', 'database', 'synced', 'unknown']) {
  test(`do not follow or output ${kind} content`, async () => {
    const { client, connect, calls, add } = fixture();
    add('reference', 'c', kind, 'other');
    add('nested', 'reference', 'page', 'PRIVATE');
    await connect();
    assert.deepEqual(await client.search('PRIVATE'), []);
    await assert.rejects(client.readPage('c'), /unsupported/);
    assert.equal(calls.inspect.includes('other'), false);
    assert.equal(calls.inspect.includes('nested'), false);
    await assert.rejects(client.readPage('nested'), /denied/);
    await assert.rejects(client.selectRoots(['reference']), /denied/);
  });
}

test('reject inconsistent child edges, truncated blocks, missing and repeated cursors', async () => {
  const { client, connect, api, items } = fixture();
  await connect();
  items.get('two').truncated = true;
  await assert.rejects(client.readPage('c'), /truncated/);
  items.get('two').truncated = false;
  api.children = async () => ({ ids: ['other'], nextCursor: null, truncated: false });
  await assert.rejects(client.search(''), /denied/);
  for (const patch of [{ truncated: true }, { nextCursor: undefined }, { nextCursor: 'loop' }]) {
    api.children = async () => ({ ids: [], nextCursor: null, truncated: false, ...patch });
    await assert.rejects(client.readPage('c'), /truncated/);
  }
});

test('provider failures are distinct, redacted and never retried', async () => {
  const { client, connect, api } = fixture();
  await connect();
  let count = 0;
  for (const [status, reason] of [[429, 'rate-limited'], [503, 'unavailable'], [403, 'denied'], [401, 'denied']]) {
    api.children = async () => { count++; throw Object.assign(new Error('fake-token PRIVATE'), { status }); };
    await assert.rejects(client.readPage('c'), { message: `notion/${reason}` });
  }
  assert.equal(count, 4);
  assert.equal(client.ready, false);
});

test('late response cannot leak on revocation, disconnect, root replacement or revision change', async () => {
  for (const change of ['scope', 'disconnect', 'roots', 'revision']) {
    const { client, connect, api, flags } = fixture();
    await connect();
    const children = api.children;
    api.children = async (...args) => {
      const result = await children(...args);
      if (change === 'scope') flags.read = false;
      if (change === 'disconnect') client.disconnect();
      if (change === 'roots') await client.selectRoots(['b']);
      if (change === 'revision') flags.revision++;
      return result;
    };
    await assert.rejects(client.readPage('c'), /denied|disconnected|select-roots|conflict/);
  }
});

test('recheck earlier blocks after reading the last batch', async () => {
  const { client, connect, api, items } = fixture();
  await connect();
  const children = api.children;
  api.children = async (token, parent, cursor) => {
    if (parent === 'three') items.get('one').parentId = 'other';
    return children(token, parent, cursor);
  };
  await assert.rejects(client.readPage('c'), /conflict/);
});

test('template requires an exact target and owner confirmation, cancellation writes nothing', async () => {
  const { client, connect, flags, calls } = fixture();
  await connect();
  await assert.rejects(client.previewTemplate('', 'Title', 'Body'), /select-target/);
  await assert.rejects(client.previewTemplate('other', 'Title', 'Body'), /denied/);
  const { previewId } = await client.previewTemplate('c', 'Title', 'Body');
  flags.manage = false;
  await assert.rejects(client.confirmTemplate(previewId), /denied/);
  flags.manage = true;
  client.cancelTemplate(previewId);
  await assert.rejects(client.confirmTemplate(previewId), /preview/);
  assert.equal(calls.create.length, 0);
});

test('revalidate target, grants, revision and root selection before create', async () => {
  for (const change of ['move', 'upstream', 'read', 'write', 'revision', 'roots', 'cancel']) {
    const { client, connect, flags, items, calls } = fixture();
    await connect();
    const { previewId } = await client.previewTemplate('c', 'Title', 'Body');
    if (change === 'move') items.get('c').parentId = 'other';
    if (change === 'upstream') items.get('c').writable = false;
    if (change === 'revision') flags.revision++;
    if (change === 'roots') await client.selectRoots(['b']);
    if (change === 'read' || change === 'write') flags[change] = false;
    const confirmation = client.confirmTemplate(previewId);
    if (change === 'cancel') client.cancelTemplate(previewId);
    await assert.rejects(confirmation, /denied|preview|conflict/);
    assert.equal(calls.create.length, 0);
  }
});

test('one immutable draft, one create, no replay or concurrent confirmation', async () => {
  const { client, connect, calls } = fixture();
  await connect();
  const draft = await client.previewTemplate('c', 'Title', 'Body');
  Object.assign(draft, { parentId: 'other', title: 'Changed', text: 'Changed' });
  const pending = client.confirmTemplate(draft.previewId);
  await assert.rejects(client.confirmTemplate(draft.previewId), /preview/);
  assert.deepEqual(await pending, { id: 'new', title: 'Title' });
  await assert.rejects(client.confirmTemplate(draft.previewId), /preview/);
  assert.deepEqual(calls.create, [{ parentId: 'c', title: 'Title', text: 'Body' }]);
});

test('captured tools expire on root selection and reauthorization, including identical roots', async () => {
  const { client, connect } = fixture();
  await connect();
  const first = client.captureRead();
  first();
  await client.selectRoots(['a', 'b']);
  assert.throws(first, /select-roots/);
  const second = client.captureRead();
  await connect();
  assert.throws(second, /disconnected/);
  assert.equal(client.ready, true);
});

test('bounded search rejects excess query, total output and result count without partial data', async () => {
  const { client, connect, add } = fixture();
  await connect();
  await assert.rejects(client.search('x'.repeat(513)), /truncated/);
  add('big', 'c', 'page', 'x'.repeat(65_536));
  await assert.rejects(client.search('x'), /truncated/);
  for (let i = 0; i < 101; i++) add(`result-${i}`, 'a', 'page', 'match');
  await assert.rejects(client.search('match'), /truncated/);
});

test('creation checks every body page under the same post-create revision and consumes uncertain receipts', async () => {
  for (const issue of ['ok', 'missing', 'changed', 'truncated', 'cursor', 'revision']) {
    const { client, connect, api, calls, items, flags } = fixture();
    await connect();
    const { previewId } = await client.previewTemplate('c', 'Title', 'First\nLast');
    const children = api.children;
    api.children = async (token, parent, cursor) => {
      const result = await children(token, parent, cursor);
      if (parent === 'new' && cursor === '1') {
        if (issue === 'missing') result.ids = [];
        if (issue === 'changed') items.get('new-1').value = 'PRIVATE';
        if (issue === 'truncated') result.truncated = true;
        if (issue === 'cursor') result.nextCursor = '1';
        if (issue === 'revision') flags.revision++;
      }
      return result;
    };
    if (issue === 'ok') assert.deepEqual(await client.confirmTemplate(previewId), { id: 'new', title: 'Title' });
    else await assert.rejects(client.confirmTemplate(previewId), { message: 'notion/unknown' });
    assert.ok(calls.children.some(([id, cursor]) => id === 'new' && cursor === '1'));
    await assert.rejects(client.confirmTemplate(previewId), /preview/);
    assert.equal(calls.create.length, 1);
  }
});

test('unknown write outcome is redacted and consumed on lost reply, invalid receipt or revocation', async () => {
  for (const issue of ['lost', 'parent', 'title', 'revoked']) {
    const { client, connect, api, calls, items, flags } = fixture();
    await connect();
    const { previewId } = await client.previewTemplate('c', 'Title', 'Body');
    const create = api.create;
    api.create = async (...args) => {
      const result = await create(...args);
      if (issue === 'lost') throw new Error('PRIVATE');
      if (issue === 'parent') items.get('new').parentId = 'b';
      if (issue === 'title') items.get('new').value = 'PRIVATE';
      if (issue === 'revoked') flags.read = false;
      return result;
    };
    await assert.rejects(client.confirmTemplate(previewId), { message: 'notion/unknown' });
    flags.read = true;
    await assert.rejects(client.confirmTemplate(previewId), /preview/);
    assert.equal(calls.create.length, 1);
  }
});
