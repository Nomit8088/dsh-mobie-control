import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { BOT_WORK_READ } from '@dsh-mobile/protocol';
import { serviceLoop } from './support/service-loop.mjs';

// Capture the actual model request body at the loopback boundary, never headers or credentials.
// The peer accepts a single tool call per step. No modelResolver or injected tool provider.
function stream(res, api, model, step) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const call = step === 1 ? { name: 'bot_discover_capabilities', arguments: '{"query":"工作查证"}' }
    : step === 2 ? { name: BOT_WORK_READ, arguments: '{"need":"status"}' } : undefined;
  const id = `call_${step}`, text = '尚未核实。';
  if (api === 'chat') {
    const chunk = { id: `chatcmpl-${step}`, object: 'chat.completion.chunk', created: 1, model };
    const delta = { role: 'assistant', ...(call ? { tool_calls: [{ index: 0, id, type: 'function', function: call }] } : { content: text }) };
    send({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] });
    send({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 } });
    return res.end('data: [DONE]\n\n');
  }
  const response = { id: `resp_${step}`, created_at: 1, model };
  const item = call ? { id: `fc_${step}`, type: 'function_call', call_id: id, ...call }
    : { id: `msg_${step}`, type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
  send({ type: 'response.created', response });
  send({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(call ? { arguments: '' } : { content: [] }) } });
  send({ type: call ? 'response.function_call_arguments.delta' : 'response.output_text.delta', output_index: 0,
    item_id: item.id, content_index: 0, delta: call?.arguments ?? text });
  send({ type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed' } });
  send({ type: 'response.completed', response: { ...response, output: [item], usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 } } });
  res.end();
}

for (const api of ['chat', 'responses']) test(`H17 默认签名私聊经正式 ${api} HTTP 适配器单步发现、查证、回答`, async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const body = await json(req);
    requests.push({ path: req.url, body });
    stream(res, api, body.model, requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const f = await serviceLoop(t, { google: [], modelLoopback: { api, port: server.address().port, requests } });
  const turn = await f.send('月结弄好了没？');
  assert.equal(turn.terminal?.status, 'completed', turn.terminal?.error?.code);
  assert.equal(requests.length, 3);
  assert.equal(f.model.calls.length, 0);
  for (const [step, { path, body }] of requests.entries()) {
    assert.equal(path, api === 'chat' ? '/v1/chat/completions' : '/v1/responses');
    assert.ok(body.stream);
    const names = (body.tools ?? []).map(tool => (tool.function ?? tool).name);
    if (step === 2) assert.deepEqual(names, []);
    else assert.ok(names.includes(BOT_WORK_READ) && names.includes('bot_discover_capabilities'));
    assert.ok(!names.includes('bot_dsh_dispatch'));
  }
  assert.match(JSON.stringify(requests[0].body), /月结弄好了没/);
  assert.doesNotMatch(JSON.stringify(requests), /评分答案|合成事实|预期动作|demo-gitlab-token/);
  const trace = await f.trace(turn.message);
  assert.deepEqual([trace.modelRequests, trace.discoveries, trace.businessCalls], [3, 1, 1]);
  assert.equal(requests.length, 3);
  assert.equal(turn.reads.length, 0);
});
