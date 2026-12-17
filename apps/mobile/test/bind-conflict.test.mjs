import assert from 'node:assert/strict';
import {reconcileTaskCommandView,describeBindRefusal} from '../src/store/bot-tasks.ts';
import {describeBotTaskState} from '../src/ui/codex/bot-task-view.ts';
const cmd={commandId:'c',kind:'bind',phase:'unknown',requestId:'r',needsVerification:false,bindRefusal:{refusal:'busy',sourceSeq:1}};
const task={syncedAt:1,state:'cancelled',latestCommand:cmd};
const result=reconcileTaskCommandView(task,[cmd],'c',{requestId:'r',phase:'unknown',bindRefusal:{refusal:'unverified',sourceSeq:2}},2);
console.log(result,describeBotTaskState(result.task.state,result.task.latestCommand),describeBindRefusal(result.commands[0]));
assert.equal(result.consistent,false);
assert.equal(describeBindRefusal(result.commands[0]),null);
assert.equal(result.task.state,'verifying');
assert.equal(result.task.latestCommand.bindRefusal,undefined);
import { guardBindViews, botTaskScopeKey, cachedTask, cachedCommand } from '../src/store/bot-tasks.ts';
import { canExplicitlyReconcileCommand } from '../src/ui/codex/bot-task-view.ts';
const base = {...task,taskId:'t',target:{},canExecute:true,canReconcileStatus:false};
const bound = {phase:'bound',requestId:'r',sessionId:'s'};
for (const reply of [bound,{requestId:'r',phase:'unknown',bindRefusal:{refusal:'busy',sourceSeq:2}},
  {requestId:'r',phase:'unknown',bindRefusal:{refusal:'unverified',sourceSeq:1}}]) {
  const frozen = reconcileTaskCommandView(base,[cmd],'c',reply,3);
  assert.equal(frozen.consistent,false);
  for (const late of [bound,cmd,reply]) {
    const next = reconcileTaskCommandView(frozen.task,frozen.commands,'c',late,4);
    assert.equal(next.consistent,false);
    assert.equal(next.task.state,'verifying');
    assert.equal(describeBindRefusal(next.commands[0]),null);
    assert.doesNotMatch(JSON.stringify(describeBotTaskState(next.task.state,next.task.latestCommand)),/未创建|重新发起|已拒绝/);
    assert.equal(canExplicitlyReconcileCommand(next.task,next.commands[0],{executeSupported:true,connected:true}).allowed,false);
  }
}
assert.equal(reconcileTaskCommandView(base,[{...bound,commandId:'c',kind:'bind'}],'c',cmd,4).task.state,'verifying');
const ctx = {accountId:'a',botId:'b',authEpoch:{botGrant:1}};
const key = botTaskScopeKey(ctx,'thread');
const locks = new Set();
const views = {scopeKey:key,items:[base],summaryItems:[base],detail:{task:{...result.task,taskId:"t"},commands:result.commands}};
const clean = guardBindViews(views,true,locks);
assert.doesNotMatch(JSON.stringify(clean),/bindRefusal|未创建|重新发起/);
const reconnect = {...views,detail:null};
assert.equal(guardBindViews(reconnect,true,locks).items[0].state,'verifying');
for (const patch of [{accountId:'other'},{botId:'other'},{authEpoch:{botGrant:2}},{authEpoch:{registration:2}}]) {
  const scopeKey = botTaskScopeKey({...ctx,...patch},'thread');
  assert.notEqual(scopeKey,key);
  assert.equal(guardBindViews({...reconnect,scopeKey},true,locks).items[0].state,'cancelled');
}
assert.equal(cachedTask(base).state,'verifying');
assert.equal(cachedCommand(cmd).bindRefusal,undefined);
