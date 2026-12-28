import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Server as HttpsServer } from 'node:https';
import { Server, Socket } from 'node:net';
import { model, provider } from './host.mjs';

// Only this child's temporary endpoints. A cold restart may reclaim its own saved WSS port.
export function guardTcp(lan) {
  const ports = new Set();
  let lanBound = false;
  let refused = 0;
  const listen = Server.prototype.listen;
  const connect = Socket.prototype.connect;
  const refuse = () => { refused++; throw new Error('non-probe TCP'); };
  Server.prototype.listen = function (...args) {
    const [options] = args;
    const host = options?.host ?? args[1];
    if (host === '127.0.0.1') {
      if ((options?.port ?? options) !== 0) refuse();
    } else {
      if (!lan || lanBound || !(this instanceof HttpsServer) || host !== lan.host || options.port !== lan.port) refuse();
      lanBound = true;
      this.prependListener('connection', socket => {
        if (socket.remoteAddress !== host || socket.localAddress !== host) {
          refused++;
          socket.destroy();
        }
      });
    }
    this.prependOnceListener('listening', () => {
      const { port } = this.address();
      const key = `${host}:${port}`;
      ports.add(key);
      this.once('close', () => ports.delete(key));
    });
    return listen.apply(this, args);
  };
  Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (!ports.has(`${options?.host}:${options?.port}`) || options.path) refuse();
    if (options.host !== '127.0.0.1' && options.localAddress !== lan?.host) refuse();
    return connect.apply(this, args);
  };
  return { get refused() { return refused; }, get listeners() { return ports.size; } };
}

export const reply = 'Controlled RC1 response';

// The test model accepts no payload. RC1 itself owns prompt admission, streaming and persistence.
export async function controlledModel({ ctx, LlmAdapter }) {
  let calls = 0;
  let gate;
  const authorization = `Bearer ${randomBytes(32).toString('hex')}`;
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== authorization || request.url !== '/' || request.method !== 'GET') {
      response.writeHead(403).end();
      return;
    }
    calls++;
    const pending = gate;
    if (pending) {
      pending.started.resolve();
      await pending.ready.promise;
    }
    response.end(reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/`;
  class LocalAdapter extends LlmAdapter {
    async listModels() { return [{ provider, id: model, name: model }]; }
    async *stream(options) {
      assert.equal(options.provider, provider);
      assert.equal(options.model, model);
      assert.equal(options.tools?.length ?? 0, 0);
      const response = await fetch(endpoint, { headers: { authorization }, signal: options.signal, redirect: 'error' });
      assert.equal(response.status, 200);
      const text = await response.text();
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter([provider], new LocalAdapter());
  return {
    get calls() { return calls; },
    hold() {
      assert.ok(!gate);
      const pending = gate = { started: Promise.withResolvers(), ready: Promise.withResolvers() };
      return { started: pending.started.promise, release() {
        if (pending === gate) gate = undefined;
        pending.ready.resolve();
      } };
    },
    async close() {
      gate?.ready.resolve();
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
    },
  };
}
