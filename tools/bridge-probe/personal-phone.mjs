import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Synthetic QR field only. The transport below never dials this address.
export const endpoint = 'wss://192.168.231.7:43782/personal/pair/v1';
export const random = length => randomBytes(length).toString('base64url');
const passphrase = Buffer.from(process.env.CETUS_RC1_WRAP ?? '', 'base64url');
delete process.env.CETUS_RC1_WRAP;
assert.equal(passphrase.length, 32);
process.once('exit', () => passphrase.fill(0));

// Simulates a persistent key handle. The two phases share only this run's encrypted key files.
export function testKey(dir, create) {
  const file = join(dir, 'test-key.pem');
  if (create) {
    mkdirSync(dir, { mode: 0o700 });
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }),
      { flag: 'wx', mode: 0o600 });
  }
  const key = createPrivateKey({ key: readFileSync(file), passphrase });
  return {
    publicKey: createPublicKey(key).export({ format: 'jwk' }).x,
    sign: text => sign(null, Buffer.from(text), key).toString('base64url'),
  };
}

// Only the Android boundary is substituted. The phone's TS socket, protocol and operation journal run unchanged.
export function phone(server, identity, dir, create = true) {
  const key = testKey(dir, create);
  const binding = join(dir, 'binding.json');
  const journal = identity.kind === 'bot' ? 'bot-operations' : 'operations';
  const operations = join(dir, `${journal}.json`);
  const read = path => existsSync(path) ? readFileSync(path, 'utf8') : null;
  const keyRef = create ? randomBytes(16).toString('hex') : JSON.parse(read(binding)).keyRef;
  const device = { keyRef, publicKeyB64url: key.publicKey };
  const listeners = new Set();
  const requests = [];
  let route, generation = 0, channel, socketId, discard, dropped = 0, deleted = false;
  const check = ref => assert.ok(!deleted && ref === keyRef);
  const active = (id, gen) => assert.ok(channel && id === socketId && gen === generation);
  const native = {
    async randomBytes(length) { return random(length); },
    async createPersonalIdentity(kind, targetId, signKey, pin) {
      assert.ok(create && !read(binding));
      assert.deepEqual({ kind, targetId, signKey, pin }, identity);
      return device;
    },
    async getPersonalIdentity(ref) { check(ref); return device; },
    async deletePersonalIdentity(ref) { check(ref); deleted = true; },
    async listPersonalBindings() { return !deleted && read(binding) ? [keyRef] : []; },
    async getPersonalBinding(ref) { check(ref); return read(binding); },
    async savePersonalBinding(ref, json) {
      check(ref);
      assert.ok(!Object.hasOwn(JSON.parse(json), 'secret'));
      writeFileSync(binding, json, { mode: 0o600 });
    },
    async personalStorageGet(ref, name) {
      check(ref);
      if (name === 'unbind') return read(join(dir, 'unbind.json'));
      assert.equal(name, journal);
      return read(operations);
    },
    async personalStorageSet(ref, name, value) {
      check(ref);
      assert.equal(name, journal);
      writeFileSync(operations, value, { mode: 0o600 });
    },
    async signPersonalText(ref, text) { check(ref); return key.sign(text); },
    async verifyText(x, text, proof) {
      assert.equal(x, identity.signKey);
      const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x } });
      return verify(null, Buffer.from(text), publicKey, Buffer.from(proof, 'base64url'));
    },
    async preparePersonalRoute(ref, url) {
      check(ref);
      assert.ok(!channel && (url === (server.endpoint ?? endpoint) || url === null));
      if (!url && server.endpoint) assert.equal(JSON.parse(read(binding)).endpoint, server.endpoint);
      route = { routeId: random(16), flow: url ? 'pair' : 'connect' };
      return { routeId: route.routeId, connectionGeneration: ++generation };
    },
    addListener(name, listener) {
      assert.equal(name, 'onPersonalSocketEvent');
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    async openPersonalSocket(routeId, gen, id) {
      assert.equal(routeId, route.routeId);
      assert.equal(gen, generation);
      socketId = id;
      const emit = (event, fields) => setImmediate(() => {
        for (const listener of listeners) listener({ event, socketId: id, connectionGeneration: gen, ...fields });
      });
      channel = await server.attach(route.flow, {
        text(text) { emit('text', { text }); },
        send(frame) {
          if (frame.t === 'res' && frame.id === discard && frame.ok && frame.value?.accepted === true) {
            dropped++;
            discard = undefined;
            channel.detach();
            emit('close', { code: 1006 });
            return;
          }
          emit('text', { text: JSON.stringify(frame) });
        },
        close(code) { emit('close', { code }); },
      });
      emit('open');
    },
    async confirmPersonalSocket(id, gen, limit) { active(id, gen); assert.equal(limit, 1048576); },
    async sendPersonalSocket(id, gen, text) {
      active(id, gen);
      const frame = JSON.parse(text);
      if (frame.t === 'req') {
        requests.push({ method: frame.method, operationId: frame.operationId ?? frame.args.operationId ?? frame.args.requestId });
        if (frame.method === 'bot/turn/send') {
          const rows = JSON.parse(read(operations)).rows;
          assert.ok(rows.some(row => row.operationId === frame.operationId && row.status === 'unknown' && row.resourceId === frame.args.threadId));
        }
        if (discard === true && frame.method === 'session/send') {
          const rows = JSON.parse(read(operations)).rows;
          assert.ok(rows.some(row => row.operationId === frame.operationId && row.status === 'unknown'));
          discard = frame.id;
        }
      }
      if (channel.sendText) await channel.sendText(text);
      else await channel.receive(frame);
    },
    async closePersonalSocket(id, gen) {
      if (id === socketId && gen === generation) { const old = channel; channel = undefined; await old?.detach(); }
    },
  };
  return { native, keyRef, requests, dropNextAck() { discard = true; }, get dropped() { return dropped; },
    assertClosed() { assert.equal(listeners.size, 0); assert.ok(!channel); } };
}
