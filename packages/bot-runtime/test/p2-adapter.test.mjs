import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

for (const finite of [false,true]) test(`T22 Mastra replaces both definitions and execution (finite=${finite})`, async () => {
  const seen = [], executed = [];
  const tool = id => createTool({ id, description:id, inputSchema:z.strictObject({}), execute: async () => { executed.push(id); return {ok:true}; } });
  const first = tool('first'), second = tool('second');
  const model = { specificationVersion:'v2',provider:'script',modelId:'script',supportedUrls:{},
    async doStream({ tools }) {
      seen.push(tools?.map(t=>t.name));
      const name = ['first','second','first'][seen.length-1];
      return {stream:new ReadableStream({start(c){
        c.enqueue({type:'stream-start',warnings:[]});
        if(name)c.enqueue({type:'tool-call',toolCallId:`id${seen.length}`,toolName:name,input:'{}'});
        c.enqueue({type:'finish',finishReason:name?'tool-calls':'stop',usage:{inputTokens:2,outputTokens:2,totalTokens:4}});
        c.close();
      }})};
    }, async doGenerate(){throw Error('unexpected');} };
  const agent = new Agent({id:'probe',name:'probe',instructions:'probe',model,tools:{first}});
  const response = await agent.stream('probe',{maxSteps:4,prepareStep:({steps})=>({tools: steps.length ? {second}:{first}, ...(finite ? {modelSettings:{maxOutputTokens:500-steps.length*4}}:{})})});
  for await (const _ of response.fullStream) { /* consume through tool execution */ }
  assert.deepEqual(seen.slice(0,3),[['first'],['second'],['second']]);
  assert.deepEqual(executed,['first','second']);
});
