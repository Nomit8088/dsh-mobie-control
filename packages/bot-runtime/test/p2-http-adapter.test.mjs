import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

function sendCall(res, api, model, step, name) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const call = { name, arguments: '{}' };
  const id = `call_${step}`;
  if (api === 'chat') {
    const chunk = { id: `chatcmpl-${step}`, object: 'chat.completion.chunk', created: 1, model };
    const delta = { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: call }] };
    send({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] });
    send({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    res.end('data: [DONE]\n\n');
  } else {
    const response = { id: `resp_${step}`, created_at: 1, model };
    const item = { id: `fc_${step}`, type: 'function_call', call_id: id, status: 'completed', ...call };
    send({ type: 'response.created', response });
    send({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } });
    send({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{}' });
    send({ type: 'response.output_item.done', output_index: 0, item });
    send({ type: 'response.completed', response: { ...response, output: [item], usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 } } });
    res.end();
  }
}

for (const api of ['chat', 'responses']) {
  test(`T22 Mastra ${api} replaces advertised and executable tools over HTTP`, async t => {
    const requests = [], executed = [], rejected = [];
    const server = createServer(async (req, res) => {
      const body = await json(req);
      requests.push({ path: req.url, body });
      // The last response deliberately requests the revoked tool.
      sendCall(res, api, body.model, requests.length, requests.length === 2 ? 'second' : 'first');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/v1`;
    const tool = id => createTool({
      id, description: id, inputSchema: z.strictObject({}),
      execute: async () => { executed.push(id); return { ok: id }; },
    });
    const first = tool('first'), second = tool('second');
    const agent = new Agent({
      id: 'probe', name: 'probe', instructions: 'probe', tools: { first },
      model: { id: 'mockprov/probe', url, apiKey: 'fake', api },
    });
    const response = await agent.stream('probe', {
      maxSteps: 3,
      prepareStep: ({ steps }) => ({ tools: steps.length ? { second } : { first } }),
    });
    for await (const event of response.fullStream) {
      if (event.type === 'tool-error') rejected.push([event.payload.toolCallId, event.payload.toolName]);
      if (event.type === 'error') throw event.payload.error;
    }
    assert.deepEqual(requests.map(({ path, body }) => {
      assert.equal(path, api === 'chat' ? '/v1/chat/completions' : '/v1/responses');
      assert.equal(body.stream, true);
      return body.tools.map(tool => api === 'chat' ? tool.function.name : tool.name);
    }), [['first'], ['second'], ['second']]);
    assert.deepEqual(executed, ['first', 'second']);
    assert.deepEqual(rejected, [['call_3', 'first']]);
  });
}
