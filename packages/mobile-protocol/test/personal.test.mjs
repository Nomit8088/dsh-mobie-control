import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePersonalHostRequest,parsePersonalHostReply,parsePersonalRequest,parsePersonalView} from '../lib/index.js';

const target={hostId:'h_'+'a'.repeat(32),sessionId:'s'};
const id='intent_01', text='  继续\n';
test('personal operations snapshot exact action shapes and retain original text',()=>{
  const send={...target,action:'enqueue',text,id};
  assert.deepEqual(parsePersonalRequest(send),send);
  for (const invalid of [{revision:0},{id:'a'},{text:' '},{text:'\u0000'},{text:'a'.repeat(16001)},{accountId:'owner'}]) {
    assert.equal(parsePersonalRequest({...send,...invalid}),null);
  }
  let read=false;
  assert.equal(parsePersonalRequest({...send,get text(){read=true;return text;}}),null);
  assert.equal(read,false);
  for (const action of ['edit','remove','pause','resume','clear','stop']) {
    const update={...target,action,...(action==='remove'||action==='edit'?{id}:{}),...(action==='edit'?{text}:{})};
    assert.equal(parsePersonalRequest(update),null);
    assert.ok(parsePersonalRequest({...update,revision:0}));
  }
});
test('personal control rejects mixed responses, wrong session views and duplicate intent IDs',()=>{
  const item={id,text,state:'waiting'};
  const view={...target,paused:false,revision:1,reason:'',items:[item]};
  const probe={action:'observe',botId:'bot',sessionId:'s',view};
  assert.ok(parsePersonalHostRequest(probe));
  assert.equal(parsePersonalHostRequest({...probe,sessionId:'s2'}),null);
  assert.equal(parsePersonalView({...view,items:[item,item]}),null);
  assert.equal(parsePersonalHostReply({accepted:true,personal:true}),null);
  assert.equal(parsePersonalHostReply({personal:true,defaultWorkspaceId:'w',sessionId:'s'}),null);
  assert.ok(parsePersonalHostReply({personal:true,defaultWorkspaceId:'w'}));
});
