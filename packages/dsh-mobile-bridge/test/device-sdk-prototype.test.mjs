import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { DeviceControlChannel } from '../src/device-control.ts';
import { CAP_DEVICE_CONTROL_V2 } from '@dsh-mobile/protocol';

const sdkRoot = process.env.DSH_SDK_ROOT ?? 'C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh';
const available = existsSync(sdkRoot + '/package.json');
test('installed DSH runtime carries true exec.agent, scopes tools, preserves sourced continuation and enforces Host policy', { skip: !available && 'Set DSH_SDK_ROOT to run against an installed DSH' }, async t => {
 const require = createRequire(pathToFileURL(sdkRoot + '/package.json'));
 const load = async name => import(pathToFileURL(require.resolve(name)).href);
 const { Context } = await load('@deepseek-ai/cordis');
 const { ToolRuntime } = await load('@deepseek-ai/dsh-tools');
 const { NativeToolExecutor } = await load('@deepseek-ai/dsh-tool-executor-native');
 const { createScope, scopeTarget } = await load('@deepseek-ai/dsh-scope');
 const { createUserMessage } = await load('@deepseek-ai/dsh-llm');
 const ctx = new Context();
 ctx.provide('systemPrompt', { tools:()=>()=>{}, section:()=>()=>{} });
 const runtime = new ToolRuntime(ctx);
 // The installed SDK dispatches batches through a contributed executor. Keep
 // its real policy/dispatch pipeline inside this isolated composition.
 const executor = new NativeToolExecutor(ctx);
 const disposeExecutor = runtime.setExecutor(executor);
 t.after(disposeExecutor);
 const messages=[];
 const agent={id:'real-agent',session:{id:'real-agent',requestHeader:()=>({config:{provider:'p',model:'m'}})},steer:message=>{messages.push(JSON.parse(JSON.stringify(message)));},inject:()=>{}};
 const scope=createScope(ctx,agent);agent.ctx=scope.ctx;
 const scoped=agent.ctx.get('tools');
 assert.notEqual(scoped,ctx.get('tools'),'agent context traces a distinct scoped tools accessor');
 const frames=[];
 const channel=new DeviceControlChannel({tools:ctx.get('tools'),hostBootId:'real-probe-boot',authorize:()=>({ok:true}),getService:name=>ctx.get(name),on:(name,handler)=>ctx.on(name,handler)});
 const connection={id:'real-conn',generation:1,deviceId:'real-phone',bindingId:'binding',capabilities:[CAP_DEVICE_CONTROL_V2],send:frame=>{frames.push(frame);queueMicrotask(()=>{
 let value;
 if(frame.method==='device/control/open')value={taskId:'task-real',generation:0,state:'ready',deadlineAt:new Date(Date.now()+60000).toISOString()};
 else if(frame.method==='device/control/close')value={taskId:'task-real',generation:0,state:'succeeded',deadlineAt:new Date(Date.now()+60000).toISOString()};
 else value={taskId:'task-real',requestId:'request-real',state:'pending',target:{kind:'resource',resourceId:'file-real'},actions:['read'],lifetime:'task',deadlineAt:new Date(Date.now()+60000).toISOString()};
 channel.onClientRes({t:'res',id:frame.id,ok:true,value},'real-conn');
 });return true;}};
 channel.connect(connection);
 const message=createUserMessage({id:'original-human',content:[{type:'text',text:'real goal'}],source:{kind:'user'}});
 const carrier=scopeTarget(agent,agent),signal=new AbortController().signal;
 t.after(async () => { channel.dispose(); await scope.dispose(); });
 assert.equal(runtime.selectExecutor(agent),executor);
 const execute = async (name, callId, args) => {
  const batch = await ctx.get('tools').execute({
   calls:[{type:'tool-call',id:callId,name,arguments:JSON.stringify(args)}],agent,signal,
  });
  assert.equal(batch.results.length,1,'one settled result per model call');
  assert.equal(batch.results[0].callId,callId);
  return batch.results[0].result;
 };
 ctx.emit(carrier,'agent/inbox/inserted',{agent,message});
 await ctx.waterfall(carrier,'agent/pre-step',{agent,messages:[message],turn:1,step:1,signal},()=>Promise.resolve({kind:'enter',messages:[message]}));
 const owner=channel.owners.require(agent);
 assert.equal(owner.owner.originInputId,message.id);
 const opened=await execute('device_control_discover','real-call-1',{deviceId:'real-phone'});
 assert.equal(opened.isError,false,JSON.stringify(opened));assert.equal(frames[0].args.owner.agentId,agent.id);
 assert.ok(ctx.get('tools').get('device_request_access',agent));
 assert.equal(ctx.get('tools').get('device_request_access'),undefined);
 const pending=await execute('device_request_access','real-call-2',{requestKey:'key',target:{kind:'resource',resourceId:'file-real'},actions:['read']});
 assert.equal(pending.isError,false,JSON.stringify(pending));
 await ctx.serial(carrier,'agent/turn-stopping',{agent,turn:1,signal});
 assert.equal(channel.owners.require(agent),owner,'normal model turn end retains pending logical task');
 channel.owners.wake(owner,'Permission updated; observe again');
 assert.equal(messages.length,1);assert.equal(messages[0].source.kind,'dsh-mobile-control');
 assert.equal(messages[0].id.startsWith('mobile-context:'),true);
 const continued=await ctx.waterfall(carrier,'agent/pre-step',{agent,messages:[messages[0]],turn:2,step:1,signal},()=>Promise.resolve({kind:'enter',messages:[messages[0]]}));
 assert.equal(continued.kind,'enter');assert.equal(channel.owners.require(agent),owner);
 const deny=ctx.on('tools/pre-execute',async(exec,next)=>{
  assert.equal(exec.agent,agent,'Host policy receives the actual owning Agent');
  return exec.name==='device_request_access'?{kind:'deny',reason:'host stricter policy'}:next();
 });
 t.after(deny);
 const before=frames.length;
 const denied=await execute('device_request_access','real-call-3',{requestKey:'key2',target:{kind:'resource',resourceId:'file-real'},actions:['read']});
 assert.equal(denied.isError,true);assert.equal(denied.error.message,'host stricter policy');
 assert.equal(frames.length,before,'Host denial runs before the v2 body');deny();
 const next=createUserMessage({id:'next-human',content:[{type:'text',text:'different goal'}],source:{kind:'user'}});
 ctx.emit(carrier,'agent/inbox/inserted',{agent,message:next});assert.equal(owner.valid,false);assert.equal(ctx.get('tools').get('device_request_access',agent),undefined);
});
