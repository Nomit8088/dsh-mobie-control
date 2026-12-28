import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
import { HostCommands, TaskOrigin } from '../lib/task-host.js';
import { assertAbruptExit } from './fixtures/abrupt-exit.mjs';

const payload = {text:'  第一个\r\n禁止推送  '};
const key = {platformId:'p',nodeId:'n',accountId:'a',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',revision:1,payloadDigest:taskHash(payload)};

test('origin is attached to actual inbox item; mixed sources, shadow, children and revocation', () => {
  let live = true, expanded = 0, effects = 0;
  const skill = {skillId:'x',source:'managed',version:'1',packageDigest:'a',providerId:'test',dependencyDigest:'b',deliveryRevision:1,grantEpoch:1,entry:'fixture'};
  const gate = new TaskOrigin({sessionId:'s',requestId:'r',grantId:'g',scopeDigest:'d',actions:['inspect'],denied:['writeCode'],skills:[skill]}, () => { if (!live) throw Error('revoked'); });
  const item = {rpcId:'bot_dsh_123'};
  gate.attach(item);
  const expand = (items, actual) => { gate.beforeExpansion('s',items,actual); expanded++; };
  for (const inputs of [[],[{...item}],[item,{...item}]]) assert.throws(() => expand(inputs,skill));
  for (const patch of [{source:'public'},{providerId:'user'},{grantEpoch:2},{entry:'alias'},{dependencyDigest:'new'}])
    assert.throws(() => expand([item],{...skill,...patch}));
  assert.equal(expanded,0);
  expand([item],skill);
  assert.equal(expanded,1);
  const effect = action => { gate.beforeEffect('s',[item],action); effects++; };
  for (const action of ['writeCode','test','publishMR','shell']) assert.throws(() => effect(action));
  assert.equal(effects,0);
  effect('inspect');
  assert.throws(() => gate.child('s',[item],['writeCode']));
  const child = gate.child('s',[item],['inspect']);
  assert.throws(() => child.beforeEffect('s',[item],'inspect'));
  live = false;
  assert.throws(() => effect('inspect'),/revoked/);
  assert.throws(() => expand([item],skill),/revoked/);
  assert.equal(effects,1);
});

for (const point of ['create','send','ack']) for (const restart of ['node','host','both']) {
  test(`${point} lost response, reopen ${restart}, status only`, async t => {
    const dir = mkdtempSync(join(tmpdir(),'cetus-p3-'));
    let node = new DatabaseSync(join(dir,'node.db')), host = new DatabaseSync(join(dir,'host.db'));
    t.after(() => {node.close(); host.close(); rmSync(dir,{recursive:true,force:true});});
    let effects = 0, evidence, live = true;
    const command = {...key,kind:point === 'create' ? 'bind':'message',commandId:'one'};
    const adapter = {
      authorize() { if (!live) throw Error('revoked'); },
      async bind() { effects++; throw Error('crash'); },
      async submit() { effects++; if (point === 'send') throw Error('crash'); return {sessionId:'s',accepted:true}; },
      async evidence() {return evidence;},
    };
    const first = new TaskJournal(node).begin(command);
    assert.equal(first.fresh,true);
    const attempt = new HostCommands(new TaskJournal(host),adapter).run(command,payload);
    if (point === 'ack') assert.equal((await attempt).phase,'accepted');
    else await assert.rejects(attempt, {code:'operation/unknown'});
    if (restart !== 'host') {node.close();node = new DatabaseSync(join(dir,'node.db'));}
    if (restart !== 'node') {host.close();host = new DatabaseSync(join(dir,'host.db'));}
    const journal = new TaskJournal(node), commands = new HostCommands(new TaskJournal(host),adapter);
    assert.equal(journal.begin(command).fresh,false);
    assert.equal((await commands.run(command,payload)).phase,point === 'ack' ? 'accepted':'unknown');
    const requestId = first.receipt.requestId;
    evidence = {requestId,sessionId:'s',...(point === 'create' ? {phase:'bound'} : {phase:'completed',turnId:'turn',sourceSeq:8})};
    assert.deepEqual(journal.record(command,await commands.run(command,payload,true)),evidence);
    assert.throws(() => journal.begin({...command,payloadDigest:taskHash('other')}),/conflict/);
    assert.throws(() => journal.begin({...command,spaceId:'other'}),/conflict/);
    await assert.rejects(commands.run(command,{text:'other'}));
    live = false;
    await assert.rejects(commands.run(command,payload,true),/revoked/);
    assert.equal(effects,1);
  });
}

import { contextParts, TASK_CONTEXT_MAX_BYTES, TASK_CONTEXT_MAX_PARTS, TASK_CONTEXT_PART_BYTES } from '@dsh-mobile/protocol/task-journal';
import { HostContext } from '../lib/task-host.js';
import { spawnSync } from 'node:child_process';

test('ordered UTF-8 context requires the approved manifest, all bytes and continuing authority', () => {
  const value = {scope:key,text:'  🧪测\r\n'.repeat(30000)+'禁止更改  '};
  const {manifest,parts} = contextParts('t','ctx',value);
  let active = true;
  const buffer = new HostContext(manifest,() => { if (!active) throw Error(); },5000);
  assert.throws(() => buffer.put({...parts[0],contextId:'other'}));
  assert.throws(() => buffer.put({...parts[0],data:parts[1].data}));
  for (const part of parts.slice(1).reverse()) assert.equal(buffer.put(part).verified,false);
  assert.throws(() => buffer.read());
  assert.equal(buffer.put(parts[1]).received,parts.length-1);
  assert.equal(buffer.put(parts[0]).verified,true);
  assert.deepEqual(buffer.read(),value);
  active = false;
  assert.throws(() => buffer.read());
  active = true;
  assert.throws(() => buffer.put(parts[0]));
  const bad = { ...manifest, digest:'0'.repeat(64) };
  const altered = new HostContext(bad,()=>{},5000);
  assert.throws(() => parts.forEach(part => altered.put({...part,...bad})));
  assert.throws(() => altered.read());
});

for (const point of ['create','send','ack']) test(`abrupt child exit at ${point} cannot repeat a committed intent`, async t => {
  const dir = mkdtempSync(join(tmpdir(),'cetus-p3-crash-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const command = {...key,kind:point === 'create' ? 'bind':'message',commandId:'crash'};
  const result = spawnSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    import {TaskJournal} from '${import.meta.resolve('@dsh-mobile/protocol/task-journal')}';
    import {HostCommands} from '${new URL('../lib/task-host.js',import.meta.url).href}';
    const node = new TaskJournal(new DatabaseSync('node.db'));
    const db = new DatabaseSync('host.db');
    const command = ${JSON.stringify(command)};
    node.begin(command);
    import {writeSync} from 'node:fs';
    const crash = () => { writeSync(1,'${point}'); process.kill(process.pid,'SIGKILL'); };
    const effect = () => {
      db.exec('CREATE TABLE effects(n); INSERT INTO effects VALUES (1)');
      if ('${point}' !== 'ack') crash();
      return {accepted:true,sessionId:'s'};
    };
    await new HostCommands(new TaskJournal(db),{authorize(){},bind:effect,submit:effect}).run(command,${JSON.stringify(payload)});
    crash();`],{cwd:dir,timeout:10000});
  assertAbruptExit(result,point);
  const node = new DatabaseSync(join(dir,'node.db')), host = new DatabaseSync(join(dir,'host.db'));
  try {
    assert.equal(new TaskJournal(node).begin(command).fresh,false);
    const commands = new HostCommands(new TaskJournal(host),{authorize(){},async evidence(){}});
    assert.equal((await commands.run(command,payload)).phase,point === 'ack' ? 'accepted':'unknown');
    assert.equal(host.prepare('SELECT count(*) n FROM effects').get().n,1);
  } finally { node.close(); host.close(); }
});

test('r8 U3: HostCommands supports digest-only statusOnly with verified actor and refuses payloadless writes', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new TaskJournal(db);
  const command = {...key,kind:'message',commandId:'digest-status'};
  const actor = {platformId:'p',nodeId:'n',accountId:'a',botId:'b',spaceId:'sp',threadId:'main',deviceId:'d'};
  const seen = [];
  let evidence;
  const adapter = {
    authorize(cmd, p, act) { seen.push({cmd, hasPayload: p !== undefined, act}); },
    async bind() { return 's'; },
    async submit() { return {accepted:true,sessionId:'s'}; },
    async evidence() { return evidence; },
  };
  const commands = new HostCommands(journal, adapter);
  // Writes without payload are always refused.
  await assert.rejects(commands.run(command, undefined, false, actor), {code:'permission/denied'});
  // Digest-only status requires an actor object.
  await assert.rejects(commands.run(command, undefined, true), {code:'permission/denied'});
  assert.equal(await commands.run(command, undefined, true, actor), null);
  assert.deepEqual(seen.pop(), {cmd: command, hasPayload: false, act: actor});
  const first = await commands.run(command, payload, false, actor);
  assert.equal(first.phase, 'accepted');
  evidence = {requestId: first.requestId, phase: 'completed', sessionId: 's', turnId: '1', sourceSeq: 7};
  const done = await commands.run(command, undefined, true, actor);
  assert.deepEqual(done, evidence);
  assert.deepEqual(seen.at(-1), {cmd: command, hasPayload: false, act: actor});
});

test('V-6: node splitting and host buffers share one part limit derived from the canonical size cap', () => {
  assert.equal(TASK_CONTEXT_PART_BYTES,48*1024);assert.equal(TASK_CONTEXT_MAX_BYTES,1_048_576);
  assert.equal(TASK_CONTEXT_MAX_PARTS,Math.ceil(1_048_576/(48*1024)));assert.equal(TASK_CONTEXT_MAX_PARTS,22);
  const at = n => ({text:'x'.repeat(n)});
  const overhead = Buffer.byteLength(JSON.stringify(at(0)));
  // The largest encodable payload splits into exactly the maximum number of parts.
  assert.equal(contextParts('t','ctx',at(TASK_CONTEXT_MAX_BYTES-overhead)).manifest.partCount,TASK_CONTEXT_MAX_PARTS);
  // One byte more cannot even be encoded, so no node can produce a larger manifest.
  assert.throws(() => contextParts('t','ctx',at(TASK_CONTEXT_MAX_BYTES-overhead+1)),/too large/);
  const manifest = {taskId:'t',contextId:'ctx',digest:'0'.repeat(64)};
  new HostContext({...manifest,partCount:TASK_CONTEXT_MAX_PARTS},()=>{},5000).close();
  assert.throws(() => new HostContext({...manifest,partCount:TASK_CONTEXT_MAX_PARTS+1},()=>{},5000));
});
