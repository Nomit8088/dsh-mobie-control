import assert from 'node:assert/strict';
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_LIMITS } from '../../../packages/mobile-protocol/lib/index.js';

const text = '交付文件\n';
const windowBytes = DEFAULT_LIMITS.fileReadChunkBytes;
const payload = () => Buffer.from(Uint8Array.from({ length: windowBytes + 17 }, (_, i) => i % 251));

// Only the synthetic declaration and phone destination are supplied by the fixture.
export async function seedFiles({ ctx, allowedId, cwd, home }) {
  const files = [join(cwd, 'note.txt'), join(cwd, 'sample.bin'), join(dirname(home), 'outside.txt')];
  for (const [i, bytes] of [text, payload(), 'not in workspace'].entries()) {
    writeFileSync(files[i], bytes, { flag: 'wx', mode: 0o600 });
  }
  const session = ctx.sessions.get(allowedId);
  session.append('deliverables/presented', { turn: 1, callId: 'probe', files: files.map(path => ({ path })) });
  assert.equal(await ctx.sessions.flush(session), true);
}

function handle(path) {
  const fd = openSync(path, 'wx+', 0o600);
  return {
    offset: 0,
    get size() { return fstatSync(fd).size; },
    writeBytes(bytes) {
      assert.ok(bytes.length > 0 && bytes.length <= windowBytes);
      assert.equal(writeSync(fd, bytes, 0, bytes.length, this.offset), bytes.length);
      this.offset += bytes.length;
    },
    readBytes(length) {
      const bytes = Buffer.alloc(length);
      this.offset += readSync(fd, bytes, 0, length, this.offset);
      return bytes;
    },
    close() { closeSync(fd); },
  };
}

export async function checkFileBounds(host, connect) {
  // Each denied RPC retires the socket. Never reuse the failed connection.
  for (const foreign of [true, false]) {
    const { client, view } = await connect();
    try {
      const files = view.files();
      const { items: [item] } = await files.list();
      const read = foreign ? client.read('file/list', { sessionId: host.otherId })
        : client.read('file/stat', { sessionId: host.allowedId, target: { seq: item.seq, index: 2 } });
      await assert.rejects(read, /permission\/denied/);
      assert.throws(() => client.check(), /permission\/denied/);
      assert.equal(view.getSnapshot().chat, undefined);
      await assert.rejects(files.list());
    } finally { await client.close(); }
  }
}

export async function checkFiles(host, view, evidence) {
  const files = view.files();
  const { items, truncated } = await files.list();
  assert.equal(truncated, false);
  assert.deepEqual(items.map(f => f.name).sort(), ['note.txt', 'sample.bin']);
  const note = items.find(f => f.name === 'note.txt'), binary = items.find(f => f.name === 'sample.bin');
  assert.equal(Buffer.from((await files.preview(note)).bytes).toString(), text);
  await assert.rejects(files.preview(binary), /capability\/unavailable/);
  evidence.visibleFiles = items.length;
  const root = dirname(host.home), output = join(root, 'export.bin');
  await files.save(binary, async () => ({
    stage: () => handle(join(root, 'staged.bin')),
    create: () => ({ open: () => handle(output), delete() { assert.fail('export failed'); } }),
  }));
  assert.ok(readFileSync(output).equals(payload()));
  evidence.exportBytes = binary.bytes;
}

export async function checkColdFiles(host, view, evidence) {
  const files = view.files();
  const { items } = await files.list();
  const note = items.find(f => f.name === 'note.txt');
  assert.equal(Buffer.from((await files.preview(note)).bytes).toString(), text);
  let chosen = false, created = false;
  await assert.rejects(files.save(note, async () => {
    chosen = true;
    writeFileSync(join(host.cwd, 'note.txt'), 'replaced during selection');
    return { stage: () => handle(join(dirname(host.home), 'cancelled.bin')), create() { created = true; } };
  }), /file\/conflict/);
  assert.ok(chosen && !created);
  evidence.changedFileRefused = true;
}
