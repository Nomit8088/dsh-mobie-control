// Offline probe only. The caller supplies independent, trusted creation and inbox
// coordinates for every turn, plus the digest of a complete physical read. Never
// derive these from a peer, a query window or the history under examination.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

export const sha256 = text => createHash('sha256').update(text,'utf8').digest('hex');
const token = value => typeof value === 'string' && /^[\w.:@+-]{1,256}$/.test(value);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const unknown = Object.freeze({phase:'unknown'});
const natural = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n,-0);
const wellFormed = s => typeof s === 'string' && s.isWellFormed();
const nonempty = s => wellFormed(s) && s.length > 0;
const texts = blocks => Array.isArray(blocks) && blocks.length > 0
  && blocks.every(b=>nonempty(b.text) && equal(b,{type:'text',text:b.text}));

/** Strict v4 structural subset. No callbacks, journal writes, receipt creation or RPC. */
export function inspectHistory(snapshot, evidence, commandId) {
  try {
    const {header,inheritedEventCount,events} = snapshot;
    const {sessionId,createdAt,workspace,inputs,physicalDigest} = evidence;
    if (!token(commandId) || !token(sessionId) || !Number.isSafeInteger(createdAt) || createdAt < 0
      || typeof workspace !== 'string' || !workspace.startsWith('/') || evidence.exclusive !== true
      || !equal({delegationDepth:0,...header},{id:sessionId,createdAt,cwd:workspace,version:4,isSeeded:false,delegationDepth:0})
      || inheritedEventCount !== 0 || !equal(snapshot,{header,inheritedEventCount,events})
      || !Array.isArray(events) || !Array.isArray(inputs) || !inputs.length
      || !digest(physicalDigest) || sha256(JSON.stringify(snapshot)) !== physicalDigest) return unknown;
    const commands = new Set(), requests = new Set(), messages = new Set();
    const calls = new Set(), compactions = new Set();
    // Only independently marked legacy fixtures may omit all assistant events.
    const withAssistant = evidence.syntheticFixture !== true;
    let pos = 0, result = unknown, surface = [];
    function unique(set,id) {
      if (!token(id) || set.has(id)) throw new Error('invalid identity');
      set.add(id);
    }
    function take(type, extra={}) {
      const event = events[pos];
      if (!natural(event.time) || !equal(event,{seq:pos,time:event.time,type,data:event.data,...extra}))
        throw new Error('unsupported event');
      if (extra.surfaceOp === 'append') surface.push(pos);
      pos++;
      return event;
    }
    function assistant(turn,step) {
      const {message,stream,...coordinates} = take('assistant/message',{surfaceOp:'append'}).data;
      const {id,source,content} = message;
      unique(messages,id);
      if (!equal(coordinates,{turn,step}) || !equal(message,{id,role:'assistant',source,content})
        || !equal(source,{kind:'model',provider:source.provider,model:source.model})
        || ![source.provider,source.model].every(nonempty) || !Array.isArray(content) || !content.length
        || !Array.isArray(stream) || stream.length !== content.length+1) throw new Error('invalid assistant');
      const finish = stream.at(-1);
      if (!natural(finish.time) || !equal(finish,{type:'chunk',time:finish.time,chunk:{type:'finish',reason:{kind:'stop'}}}))
        throw new Error('unfinished assistant');
      const advertised = [];
      for (const [index,block] of content.entries()) {
        const chunk = stream[index], {time0,dt} = chunk;
        const text = block.type === 'text', parts = text ? chunk.texts : chunk.args;
        if (!natural(time0) || !Array.isArray(parts) || !parts.length || !parts.every(wellFormed)
          || !Array.isArray(dt) || dt.length !== parts.length-1 || !dt.every(natural)) throw new Error('invalid stream');
        if (text) {
          if (!equal(chunk,{type:'text-chunks',time0,index,dt,texts:parts})
            || !nonempty(block.text) || !equal(block,{type:'text',text:parts.join('')})) throw new Error('text mismatch');
        } else {
          const {id,name} = block;
          unique(calls,id);
          if (!token(name) || !equal(chunk,{type:'tool-call-chunks',time0,index,dt,id,name,args:parts})
            || !equal(block,{type:'tool-call',id,name,arguments:parts.join('')})) throw new Error('tool mismatch');
          advertised.push(block);
        }
      }
      // Only serial, successful text results are covered by the installed-loop fixture.
      for (const {id:callId,name,arguments:args} of advertised) {
        if (!equal(take('tool/call').data,{turn,step,callId,name,arguments:args})) throw new Error('unmatched call');
        const data = take('tool/result',{surfaceOp:'append'}).data;
        const {id,content} = data.message;
        unique(messages,id);
        if (!texts(content) || !equal(data,{turn,step,message:{id,role:'tool',toolCallId:callId,isError:false,
          source:{kind:'tool',callId},content}})) throw new Error('unmatched result');
      }
      return advertised.length > 0;
    }
    function compact() {
      // Restrict manual compaction to whole-surface replacements between closed turns.
      const start = take('compaction/start'), {compactionId} = start.data;
      unique(compactions,compactionId);
      const entry = take('compaction/summary');
      const {summary,shadowedTokenCount,provider,model} = entry.data;
      const first = surface[0], last = surface.at(-1);
      if (!equal(start.data,{compactionId,turn:null}) || !texts(summary) || !natural(shadowedTokenCount)
        || !shadowedTokenCount || ![provider,model].every(nonempty)
        || !equal(entry.data,{compactionId,summary,shadowedRange:{start:first,end:last},shadowedSeqs:surface,
          shadowedTokenCount,provider,model})) throw new Error('invalid summary');
      const checkpoint = take('user/message',{sourceEventSeqs:[start.seq,entry.seq,...surface],
        surfaceOp:{op:'replace',startSeq:first,endSeq:last}});
      const {id,content:[prefix]} = checkpoint.data;
      unique(messages,id);
      // The v4 checkpoint preamble is version-specific. Reject unrecognized framing.
      if (!texts([prefix]) || sha256(prefix.text) !== '7986ebcdf3457b678a1d08a59d9ec746ade700b5a5cb036c72284169103aca2d'
        || !equal(checkpoint.data,{id,role:'user',source:{kind:'compact-checkpoint',compactionId},
          content:[prefix,...summary,{type:'text',text:'</compacted-summary>'}]})
        || !equal(take('compaction/end').data,start.data)) throw new Error('invalid checkpoint');
      surface = [checkpoint.seq];
    }
    for (const [index,input] of inputs.entries()) {
      const {commandId:id,requestId,messageId,textDigest,insertSeq,turn} = input;
      if (![id,requestId,messageId].every(token) || !digest(textDigest) || commands.has(id) || requests.has(requestId)
        || messages.has(messageId) || insertSeq !== pos || turn !== index+1) return unknown;
      commands.add(id); requests.add(requestId); messages.add(messageId);
      const added = take('agent/inbox/spliced').data;
      const message = added.inserted[0], text = message.content[0].text;
      if (typeof text !== 'string' || !text.length || !text.isWellFormed() || sha256(text) !== textDigest
        || !equal(message,{id:messageId,role:'user',source:{kind:'user',rpcId:requestId},content:[{type:'text',text}]})
        || !equal(added,{target:'next-turn',start:0,inserted:[message]})
        || !equal(take('turn/start').data,{turn})
        || !equal(take('agent/inbox/spliced').data,{target:'next-turn',start:0,removedCount:1,inserted:[]})) return unknown;
      let step = 0;
      do {
        step++;
        if (!equal(take('step/start').data,{turn,step})) return unknown;
        if (step === 1) {
          if (!equal(take('user/message',{surfaceOp:'append'}).data,message)) return unknown;
        }
        const more = withAssistant && assistant(turn,step);
        if (!equal(take('step/end').data,{turn,step})
          || (withAssistant && more !== (events[pos]?.type === 'step/start'))) return unknown;
      } while (events[pos]?.type === 'step/start');
      const end = take('turn/end');
      if (!equal(end.data,{turn,reason:{kind:'completed'}})) return unknown;
      if (withAssistant && events[pos]?.type === 'compaction/start') compact();
      if (id === commandId) result = {phase:'completed',sessionId,requestId,turnId:String(turn),sourceSeq:end.seq};
    }
    return pos === events.length ? result : unknown;
  } catch { return unknown; }
}

/** Read-only notification hints. Resume each connection from an independently verified
 * physical prefix. Neither a cursor nor an observed event can establish completion. */
export async function* followHistory(controller, prefix, evidence, signal) {
  const {sessionId,workspace,createdAt,exclusive,physicalDigest} = evidence;
  const header = {id:sessionId,cwd:workspace,createdAt,version:4,isSeeded:false,delegationDepth:0};
  if (!token(sessionId) || !natural(createdAt) || typeof workspace !== 'string' || !workspace.startsWith('/')
    || exclusive !== true || evidence.syntheticFixture === true || prefix.inheritedEventCount !== 0 || !Array.isArray(prefix.events)
    || !equal({delegationDepth:0,...prefix.header},header) || sha256(JSON.stringify(prefix)) !== physicalDigest)
    throw new Error('unverified prefix');
  signal.throwIfAborted();
  const address = Object.freeze({kind:'session',sessionId});
  const request = {address,maxMessages:50};
  const seen = prefix.events.map((event,i)=>{
    if (event.seq !== i) throw new Error('invalid prefix sequence');
    return sha256(JSON.stringify(event));
  });
  const stream = controller.follow({...request,activate:false},signal);
  try {
    const {done,value:opening} = await stream.next();
    signal.throwIfAborted();
    const cut = opening?.cursor;
    if (done || opening?.type !== 'snapshot' || !equal({delegationDepth:0,...opening.header},header)
      || !(cut === -1 || natural(cut)) || cut < seen.length-1 || opening.projections?.asOfSeq !== cut)
      throw new Error('invalid opening snapshot');
    function record(frame) {
      const event = frame?.event;
      if (frame?.type !== 'event' || !natural(event?.seq) || !natural(event.time) || !nonempty(event.type)
        || !event.data || typeof event.data !== 'object') throw new Error('invalid event');
      return {seq:event.seq,hash:sha256(JSON.stringify(event))};
    }
    // Walk to the beginning to check the complete trusted prefix, even across a reconnect.
    let page = opening, before = cut+1;
    const pending = [];
    while (true) {
      signal.throwIfAborted();
      if (page.cursor !== cut || !Array.isArray(page.records) || page.records.length > before
        || (!page.records.length && before)) throw new Error('invalid history page');
      for (let i=page.records.length-1; i>=0; i--) {
        const {seq,hash} = record(page.records[i]);
        if (seq !== --before || (seq < seen.length && hash !== seen[seq])) throw new Error('history mismatch');
        if (seq >= seen.length) pending.push(hash);
      }
      if (page.hasMore !== (before > 0)) throw new Error('inconsistent page boundary');
      if (!before) break;
      page = await controller.events({...request,throughSeq:cut,beforeSeq:before},signal);
    }
    while (pending.length) {
      signal.throwIfAborted();
      seen.push(pending.pop());
      yield {sessionId,seq:seen.length-1};
    }
    while (true) {
      signal.throwIfAborted();
      const next = await stream.next();
      signal.throwIfAborted();
      if (next.done) return;
      const {seq,hash} = record(next.value);
      if (seq > seen.length || (seq < seen.length && seen[seq] !== hash)) throw new Error('stream mismatch');
      if (seq === seen.length) {
        seen.push(hash);
        yield {sessionId,seq};
      }
    }
  } finally { await stream.return(); }
}
