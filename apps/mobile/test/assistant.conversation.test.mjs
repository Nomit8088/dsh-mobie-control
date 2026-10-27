import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAssistantEvent, boundHistory, createConversationStore, summarizeSkillResult } from '../src/agent/conversation.ts';
import { DeviceAuthorization, authorizeDeviceKernel } from '../src/device/authorization.ts';
import { FilePolicyEngine } from '../src/device/file-policy.ts';

function memory() {
  const values = new Map();
  return { get: async key => values.get(key) ?? null, set: async (key,value) => { values.set(key,value); }, delete: async key => { values.delete(key); }, keys: async () => [...values.keys()] };
}

test('conversation restores waiting as cancelled and running as unknown without replaying actions', async () => {
  const backing = memory();
  const store = createConversationStore(backing);
  await store.save({ entries: [{ id:'w', role:'action', text:'write', status:'waiting' }, { id:'r', role:'action', text:'write', status:'running' }], history: [] });
  const live = await store.load();
  assert.equal(live.entries[0].status, 'waiting');
  assert.equal(live.entries[1].status, 'running');
  live.entries[0].status = 'failed';
  assert.equal((await store.load()).entries[0].status, 'waiting');
  const restored = await createConversationStore(backing).load();
  assert.equal(restored.entries[0].status, 'cancelled');
  assert.equal(restored.entries[1].status, 'unknown');
  assert.match(restored.entries[1].detail, /结果未确认/);
  await store.clear();
  assert.deepEqual(await store.load(), { entries:[], history:[] });
});

test('conversation serializes writes so clear cannot resurrect an older save', async () => {
  const data = memory();
  const store = createConversationStore(data);
  const first = store.save({ entries:[{id:'u', role:'user', text:'first'}],history:[] });
  const clear = store.clear();
  await Promise.all([first, clear]);
  assert.deepEqual((await store.load()).entries, []);
});

test('history bounds preserve complete tool call/result turns and drop trusted system prompts', () => {
  const history = [{role:'system',content:'old'}];
  for (let i=0;i<10;i++) history.push({role:'user',content:'question '+i},{role:'assistant',content:'',tool_calls:[{id:'c'+i,name:'photos.recent',arguments:'{}'}]},{role:'tool',content:'{}',tool_call_id:'c'+i},{role:'assistant',content:'done'});
  const bounded = boundHistory(history);
  assert.equal(bounded.length,32);
  assert.equal(bounded[0].content,'question 2');
  assert.equal(bounded.at(-2).tool_call_id,'c9');
  assert.equal(history.length,41);
});

test('same-named actions have independent statuses keyed by model call id', () => {
  let entries = applyAssistantEvent([], {kind:'tool-confirmation',callId:'1',name:'app.open',argsSummary:'first'},'turn');
  entries = applyAssistantEvent(entries, {kind:'tool-call',callId:'1',name:'app.open',argsSummary:'first'},'turn');
  entries = applyAssistantEvent(entries, {kind:'tool-rejected',callId:'2',name:'app.open',reason:'tool-budget-exceeded'},'turn');
  entries = applyAssistantEvent(entries, {kind:'tool-result',callId:'1',name:'app.open',ok:true,detail:'done',value:{ok:true,opened:true}},'turn');
  assert.equal(entries.length,2);
  assert.equal(entries[0].status,'opened');
  assert.equal(entries[1].status,'cancelled');
  assert.match(entries[1].detail,/上限/);
});

test('external draft summaries never claim saved or sent and distinguish failed handlers', () => {
  assert.match(summarizeSkillResult('calendar.insert',{ok:true,opened:true}).text,/请在日历中确认保存/);
  assert.match(summarizeSkillResult('sms.draft',{ok:true,opened:true}).text,/确认发送/);
  assert.equal(summarizeSkillResult('sms.draft',{ok:false,opened:false}).status,'failed');
  const entries = applyAssistantEvent([], {kind:'tool-result',callId:'w',name:'files.write',ok:false,detail:'写入已开始但结果未确认'},'turn');
  assert.equal(entries[0].status,'unknown');
});

test('reported file roots are intersected with actual phone tool scopes', async () => {
  const authorization = new DeviceAuthorization(memory());
  await authorization.grant('fs.list','fs.list:content://tree/allowed');
  const rows = await authorization.states([{id:'fs.list',v:1,state:'granted',granted:['/app','content://tree/allowed','content://tree/private']}]);
  assert.deepEqual(rows[0].granted,['content://tree/allowed']);
  await authorization.revoke('fs.list');
  assert.equal((await authorization.states(rows))[0].state,'denied');
});

test('file tickets cannot escape through prefix siblings or outlive their underlying grant', async () => {
  let at = 1;
  let grants = [];
  let tickets = [];
  const engine = new FilePolicyEngine({loadGrants:async()=>grants,saveGrants:async x=>{grants=x},loadTickets:async()=>tickets,saveTickets:async x=>{tickets=x},appendAudit:async()=>{},loadAudit:async()=>[]},()=>at);
  const grant = await engine.addGrant({displayName:'folder',treeUri:'content://tree/root',mode:'rw',source:'saf',expiresAt:50});
  const ticket = await engine.approveWrite(grant.grantId,'content://tree/root/notes');
  assert.equal((await engine.consumeTicket(ticket.ticketId,'content://tree/root/notes-evil/file')).ok,false);
  assert.equal((await engine.consumeTicket(ticket.ticketId,'content://tree/root/notes/file')).ok,true);
  at=51;
  assert.equal((await engine.consumeTicket(ticket.ticketId,'content://tree/root/notes/file')).ok,false);
  await assert.rejects(()=>engine.approveWrite(grant.grantId,'content://tree/root/notes'));
});
