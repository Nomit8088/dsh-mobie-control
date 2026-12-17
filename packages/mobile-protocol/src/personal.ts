export const BOT_CAP_PERSONAL = 'bot/v1/personal' as const;
export interface PersonalTarget { hostId: string; sessionId: string }
export type PersonalAction = {action:'list'|'pause'|'resume'|'clear'|'stop'}
  | {action:'enqueue'; id:string; text:string}
  | {action:'edit'; id:string; text:string}
  | {action:'remove'; id:string};
export type PersonalRequest = PersonalTarget & PersonalAction & {revision?:number};
export interface PersonalView extends PersonalTarget {
  revision:number;
  paused:boolean;
  state?:PersonalState;
  reason:string;
  items:readonly {id:string; text:string; state:'waiting'|'sending'|'accepted'|'unknown'}[];
}
export type PersonalState = 'idle'|'running'|'waiting'|'completed'|'stopped'|'failed'|'unknown'|'conflict';
export interface PersonalObservation {
  state:PersonalState;
  nativePending:boolean;
  requestId?:string;
  completedId?:string;
  endedId?:string;
  /** Last abnormal end remains visible even when a later native turn completed between polls. */
  interruption?:string;
  location?:string;
  cursor:string;
}
export type PersonalHostRequest = {botId:string} & (
  | {action:'observe'; sessionId:string; requestId?:string; view?:PersonalView; ack?:string}
  | {action:'send'; sessionId:string; requestId:string; text:string; cursor:string}
  | {action:'stop'; sessionId:string; cursor:string}
  | {action:'discover'}
  | {action:'open'; workspaceId:string; requestId:string}
  | {action:'workspace'; mode:'register'|'create'|'worktree'; name:string; workspaceId?:string});
export type PersonalHostReply = {observation:PersonalObservation; command?:{id:string; request:PersonalRequest}}
  | {personal:true; defaultWorkspaceId?:string}
  | {accepted:true} | {workspaceId:string;sessionId?:string};

import { platformParseData } from './platform-data.ts';
import { platformExact, platformInteger } from './platform.ts';

const key = (v:unknown) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/u.test(v);
const id = (v:unknown) => typeof v === 'string' && /^[\w-]{8,128}$/u.test(v);
const text = (v:unknown) => typeof v === 'string' && v.length <= 16000 && !!v.trim() && !/[\0\p{Cs}]/u.test(v);
const bool = (v:unknown) => typeof v === 'boolean';
const target = {hostId:(v:unknown) => typeof v === 'string' && /^h_[0-9a-f]{32}$/u.test(v), sessionId:key};
const optional = (v:unknown, field:string, check:(x:unknown)=>boolean) => Object.hasOwn(v as object,field) ? {[field]:check} : {};
const oneOf = (...values:string[]) => (v:unknown) => typeof v === 'string' && values.includes(v);
function request(v:unknown) {
  const action = (v as PersonalRequest).action;
  const base = {...target, action:oneOf(action)};
  switch (action) {
    case 'list': return platformExact(v, base);
    case 'enqueue': return platformExact(v, {...base,id,text});
    case 'edit': return platformExact(v, {...base,id,text,revision:platformInteger});
    case 'remove': return platformExact(v, {...base,id,revision:platformInteger});
    case 'pause': case 'resume': case 'stop': case 'clear': return platformExact(v, {...base,revision:platformInteger});
    default: return false;
  }
}
const validState = oneOf('idle','running','waiting','completed','stopped','failed','unknown','conflict');
function view(v:unknown) {
  return platformExact(v, {...target, revision:platformInteger, paused:bool,...optional(v,'state',validState),
    reason:x=>typeof x === 'string' && x.length<=512,
    items:x=>Array.isArray(x) && x.length<=128 && x.every(i=>platformExact(i,{id,text,state:oneOf('waiting','sending','accepted','unknown')}))
      && new Set(x.map(i=>i.id)).size===x.length});
}
export const parsePersonalRequest = (v:unknown) => platformParseData<PersonalRequest>(v,request);
export const parsePersonalView = (v:unknown) => platformParseData<PersonalView>(v,view);
export const parsePersonalHostRequest = (raw:unknown) => platformParseData<PersonalHostRequest>(raw,v=>{
  const action = (v as PersonalHostRequest).action;
  const base = {action:oneOf(action),botId:key};
  switch(action) {
    case 'discover': return platformExact(v,base);
    case 'open': return platformExact(v,{...base,workspaceId:key,requestId:id});
    case 'workspace': return platformExact(v,{...base,mode:oneOf('register','create','worktree'),
      name:x=>typeof x==='string' && x.length<=256 && !!x.trim() && !/[\p{Cc}\p{Cs}]/u.test(x),...optional(v,'workspaceId',key)});
    case 'send': return platformExact(v,{...base,sessionId:key,requestId:id,text,cursor:key});
    case 'stop': return platformExact(v,{...base,sessionId:key,cursor:key});
    case 'observe': return platformExact(v,{...base,sessionId:key,...optional(v,'requestId',id),...optional(v,'ack',id),...optional(v,'view',view)})
      && (!Object.hasOwn(v as object,'view') || (v as {view:PersonalView}).view.sessionId === (v as PersonalTarget).sessionId);
    default: return false;
  }
});
export const parsePersonalHostReply = (raw:unknown) => platformParseData<PersonalHostReply>(raw,v=>
  platformExact(v,{personal:x=>x===true,...optional(v,'defaultWorkspaceId',key)}) ||
  platformExact(v,{accepted:x=>x===true}) || platformExact(v,{workspaceId:key,...optional(v,'sessionId',key)}) || platformExact(v,{
    observation:x=>platformExact(x,{state:validState,
      nativePending:bool,cursor:key,...optional(x,'interruption',key),...optional(x,'location',key),...optional(x,'requestId',id),...optional(x,'completedId',id),...optional(x,'endedId',id)}),
    ...optional(v,'command',x=>platformExact(x,{id,request}))}));
