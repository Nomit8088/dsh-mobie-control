import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPanel, exchangePanel } from '../lib/personal-panel.js';

const hostId = 'h_'+'a'.repeat(32);
const scope = JSON.stringify(['account','node',hostId,1]);
const target = {hostId,sessionId:'session'};
const item = {id:'intent0001',text:'original',state:'waiting'};
const view = {...target,revision:1,paused:false,reason:'',items:[item]};

test('owner Web edits use one live authorized session revision and await node acknowledgment', async () => {
  let route, allowed = true, closed = false;
  const dispose = registerPanel({register(r){route=r; return async()=>{closed=true};}},scope,'bot',()=>allowed);
  const rpc = (args,header='1') => route.fetch(new Request('http://localhost'+route.path,{method:'POST',
    headers:{'content-type':'application/json','x-cetus-panel':header},body:JSON.stringify(args)}));
  const list = {...target,action:'list'};
  const edit = {...target,action:'edit',id:item.id,text:'new',revision:1};
  assert.equal((await rpc(list)).status,403);
  exchangePanel(scope,'bot','session',view);
  assert.equal((await rpc(list,'')).status,403);
  assert.equal((await rpc({...list,sessionId:'other'})).status,403);
  assert.equal((await rpc({...edit,revision:0})).status,409);
  assert.equal((await rpc({...list,action:'stop',revision:1})).status,403);
  assert.equal((await rpc({...list,action:'enqueue',text:'new',id:item.id})).status,403);
  assert.equal((await (await rpc(edit)).json()).pending,true);
  assert.equal((await rpc(edit)).status,409);
  assert.equal(exchangePanel(scope,'other','session',view),undefined);
  const command = exchangePanel(scope,'bot','session',view);
  assert.deepEqual(command.request,edit);
  assert.equal(exchangePanel(scope,'bot','session',view).id,command.id);
  assert.equal(exchangePanel(scope,'bot','session',{...view,revision:2,items:[{...item,text:'new'}]},command.id),undefined);
  exchangePanel(scope,'bot','session',view);
  const snapshot = await (await rpc(list)).json();
  assert.equal(snapshot.pending,false);
  assert.equal(snapshot.view.items[0].text,'new');
  allowed=false;
  assert.equal((await rpc(list)).status,403);
  assert.equal((await rpc({action:'sessions'})).status,403);
  await dispose();
  allowed=true;
  assert.equal(closed,true);
  assert.equal((await rpc(list)).status,403);
});
