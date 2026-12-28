import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';

export const reply = '回环回复';

// Exercise the runtime's real provider adapter. The second process has no model endpoint at all.
export async function loopbackModel(marker) {
  let calls = 0, catalogs = 0, tools = 0, invalid = 0;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, undefined);
      if (req.method === 'GET' && req.url === '/v1/models') {
        catalogs++;
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'text' }] }));
      }
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.method, 'POST');
      assert.equal(++calls, 1);
      const body = await json(req);
      tools += body.tools?.length ?? 0;
      assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream', 'stream_options']);
      assert.equal(body.model, 'text');
      assert.equal(body.stream, true);
      assert.equal(body.stream_options.include_usage, true);
      assert.ok(Number.isSafeInteger(body.max_tokens) && body.max_tokens > 0);
      assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
      assert.equal(body.messages[1].content, marker);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null, usage) => res.write(`data: ${JSON.stringify({
        id: 'chatcmpl-local', object: 'chat.completion.chunk', model: body.model, created: 1,
        choices: [{ index: 0, delta, finish_reason }], usage,
      })}\r\n\r\n`);
      chunk({ role: 'assistant', content: reply.slice(0, 2) });
      chunk({ content: reply.slice(2) });
      chunk({}, 'stop', { prompt_tokens: 25, completion_tokens: 2, total_tokens: 27 });
      res.end('data: [DONE]\r\n\r\n');
    } catch {
      invalid++;
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    evidence() {
      assert.ok(catalogs > 0);
      assert.equal(invalid, 0);
      assert.equal(tools, 0);
      assert.equal(calls, 1);
      return { modelCalls: calls, tools };
    },
    async close() { server.closeAllConnections(); await server[Symbol.asyncDispose](); },
  };
}
