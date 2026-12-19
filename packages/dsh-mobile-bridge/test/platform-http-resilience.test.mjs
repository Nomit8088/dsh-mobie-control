import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Agent } from 'node:https';
import { createServer as createTcpServer } from 'node:net';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { connect } from 'node:tls';
import { createNodePlatformTransport, platformRetryAfterMs, signPlatformRequest } from '../src/platform-http.ts';

const origin = 'https://platform.example.com';
const poll = { method: 'GET', path: '/poll', control: true };

async function fixture(t, handler, onConnection) {
  const server = createServer(handler);
  if (onConnection) server.on('connection', onConnection);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const client = createNodePlatformTransport({ origin, baseUrl });
  t.after(() => { client.close(); server.close(); server.closeAllConnections(); });
  assert.equal(client.baseUrl, baseUrl);
  return client;
}

test('control reuses its own connection while background slots are full', async t => {
  const sockets = new Set();
  const live = new Set();
  const full = Promise.withResolvers();
  const client = await fixture(t, (req, res) => {
    assert.equal(req.headers.host, 'platform.example.com');
    if (req.url === '/hold') {
      sockets.add(req.socket);
      if (sockets.size === 6) full.resolve();
    } else {
      assert.ok(!sockets.has(req.socket));
      res.end(String(req.socket.remotePort));
    }
  }, socket => {
    live.add(socket);
    socket.once('close', () => live.delete(socket));
  });
  const pending = Array.from({ length: 9 }, () => assert.rejects(
    client.send({ method: 'GET', path: '/hold' }), { code: 'ERR_TRANSPORT_CLOSED' },
  ));
  await full.promise;
  const first = await client.send({ ...poll, timeoutMs: 1000 });
  const second = await client.send({ ...poll, timeoutMs: 1000 });
  assert.equal(first.text, second.text);
  assert.equal(sockets.size, 6);
  client.close();
  await Promise.all(pending);
  for (let i = 0; i < 100 && live.size; i++) await pause(10);
  assert.equal(live.size, 0);
  await assert.rejects(client.send(poll), { code: 'ERR_TRANSPORT_CLOSED' });
});

test('deadline and external cancellation settle queued writes without sending them', async t => {
  const requests = [];
  const full = Promise.withResolvers();
  const client = await fixture(t, (req, res) => {
    requests.push(req.url);
    if (requests.length === 2) full.resolve();
    if (req.url !== '/poll') res.end();
  });
  const active = new AbortController();
  const waits = [1, 2].map(() => assert.rejects(client.send({ ...poll, signal: active.signal }), { code: 'ABORT_ERR' }));
  await full.promise;
  const write = { method: 'POST', path: '/write', body: '{}', control: true };
  await assert.rejects(client.send({ ...write, timeoutMs: 50 }), { code: 'ETIMEDOUT', phase: 'request' });
  const cancel = new AbortController();
  const pending = client.send({ ...write, signal: cancel.signal });
  cancel.abort();
  await assert.rejects(pending, { code: 'ABORT_ERR' });
  await assert.rejects(client.send({ ...write, signal: cancel.signal }), { code: 'ABORT_ERR' });
  active.abort();
  await Promise.all(waits);
  await client.send({ ...poll, path: '/ready', timeoutMs: 1000 });
  assert.deepEqual(requests, ['/poll', '/poll', '/ready']);
});

test('a streaming response cannot extend the explicit deadline and an interrupted POST is not replayed', async t => {
  const requests = [];
  const client = await fixture(t, (req, res) => {
    requests.push(req.url);
    if (req.url === '/write') return req.socket.destroy();
    if (req.url === '/ready') return res.end();
    const timer = setInterval(() => res.write('x'), 10);
    res.on('close', () => clearInterval(timer));
  });
  await assert.rejects(client.send({ ...poll, timeoutMs: 100 }), { code: 'ETIMEDOUT', phase: 'request' });
  await client.send({ ...poll, path: '/ready' });
  await assert.rejects(client.send({ method: 'POST', path: '/write', control: true, body: '{}' }));
  assert.deepEqual(requests, ['/poll', '/ready', '/write']);
});

test('the four-second connection budget includes a stalled TLS handshake', async t => {
  const server = createTcpServer(socket => socket.resume());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.mock.method(Agent.prototype, 'createConnection', () => connect({ host: '127.0.0.1', port: server.address().port }));
  const client = createNodePlatformTransport({ origin, baseUrl: origin });
  t.after(() => { client.close(); server.close(); });
  await assert.rejects(client.send({ ...poll, timeoutMs: 6000 }), { code: 'ETIMEDOUT', phase: 'connect' });
});

test('signed control requests send cancellation and deadline options to the challenge', async () => {
  const signal = new AbortController().signal;
  const transport = { origin, async send(request) {
    assert.equal(request.path, '/api/v1/auth/challenges');
    assert.equal(request.control, true);
    assert.equal(request.signal, signal);
    assert.equal(request.timeoutMs, 5000);
    return { status: 429, text: 'limited', headers: { 'retry-after': '12' } };
  } };
  await assert.rejects(signPlatformRequest(transport, {}, {
    ...poll, timeoutMs: 5000, signal, payload: {},
    identity: { deviceId: null, publicKey: null, hostId: 'host', registrationId: null },
  }), { challengeStatus: 429, retryAfterMs: 12000 });
  for (const invalid of [undefined, ['4', '5'], '-1', '2.5', '1e2', '9999999999999999999']) {
    assert.equal(platformRetryAfterMs(invalid), undefined);
  }
});
