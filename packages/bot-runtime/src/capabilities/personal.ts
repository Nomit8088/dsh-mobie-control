import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { BotError, parsePersonalRequest, type BotDshDispatchReceipt } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import type { BotLedger } from '../ledger.ts';
import type { BotSessionActor } from '../admission.ts';
import { redactDshText, type BotDshDispatch } from '../dsh-dispatch.ts';

const hostId = z.string().regex(/^h_[a-f0-9]{32}$/u);
const id = z.string().regex(/^[\w.:@+-]{1,256}$/u);
const inputSchema = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('inspect'),hostId}),
  z.strictObject({action:z.literal('sessions'),hostId,workspaceId:id}),
  z.strictObject({action:z.literal('workspace'),hostId,mode:z.enum(['register','create','worktree']),
    name:z.string().min(1).max(96),workspaceId:id.optional()}),
  z.strictObject({action:z.literal('route'),hostId,workspaceId:id,sessionId:id.optional(),
    choice:z.enum(['only_match','explicit_session','new_task','explicit_new'])}),
]);

export function personalTool(service:BotDshDispatch, actor:BotSessionActor, signal:AbortSignal,
  original:{text:string;turnId:string;ledger:BotLedger}, receipt:(r:BotDshDispatchReceipt)=>void) {
  const {botId,accountId} = actor;
  const {text,turnId,ledger} = original;
  const intent = taskHash(['personal',accountId,botId,turnId]);
  type Workspace = {workspaceId:string;title:string};
  type Session = {sessionId:string;workspaceId:string;status:string;title:string};
  const inspected = new Map<string,{epoch:string;workspaces:Workspace[];sessions:Map<string,Session[]>}>();
  const deny = () => new BotError('dsh/target-changed');
  return createTool({id:'bot_dsh_personal',requireApproval:false,inputSchema,
    description: `For personal DSH work requested by the current user only. Read list_hosts first. Inspect authorized hosts and sessions before routing. Respect explicit machine, project, version and session, then continuity and verified context. Ask about ambiguity. Use the default workspace for general work. For new tasks open a new session. For continuation use the one matching existing session. Register or create only the requested project. Prefer a standalone worktree for parallel writes. Never switch hosts on failure. Route sends only this user's original message once. Report queued separately from delivered and finished. Do not retry unknown outcomes.`,
    execute:async args=>{
      signal.throwIfAborted();
      const {hostId} = args;
      const epoch = service.personalEpoch(actor,hostId);
      if (args.action === 'inspect') {
        const info = await service.personal(actor,hostId,{action:'discover',botId},signal,epoch);
        if (!('personal' in info)) throw deny();
        const {workspaces} = await service.read(actor,{action:'list_workspaces',hostId},signal) as {workspaces:Workspace[]};
        inspected.set(hostId,{epoch,workspaces,sessions:new Map()});
        return {...info,workspaces};
      }
      const host = inspected.get(hostId);
      if (!host || host.epoch !== epoch) throw deny();
      const workspace = host.workspaces.find(w=>w.workspaceId===args.workspaceId);
      if (args.action==='workspace') {
        if (args.mode==='worktree' ? !workspace : !!args.workspaceId) throw deny();
        ledger.personalOpen.reserve(accountId,botId,`workspace:${turnId}`,epoch);
        const result = await service.personal(actor,hostId,{...argsWithoutHost(args),botId},signal,epoch);
        if (!('workspaceId' in result)) throw deny();
        inspected.delete(hostId);
        return {...result,next:'inspect'};
      }
      if (!workspace) throw deny();
      const {workspaceId} = workspace;
      const current = await service.read(actor,{action:'list_sessions',hostId,workspaceId},signal) as {sessions:Session[];hasMore:boolean};
      if (current.sessions.some(s=>s.workspaceId!==workspaceId)) throw deny();
      if (args.action==='sessions') {
        host.sessions.set(workspaceId,current.sessions);
        return current;
      }
      const previous = host.sessions.get(workspaceId);
      const fresh = args.choice==='new_task' || args.choice==='explicit_new';
      if (!previous || fresh === !!args.sessionId || (args.choice==='only_match' && (current.hasMore || current.sessions.length!==1))
        || (!fresh && ![previous,current.sessions].every(list=>list.some(s=>s.sessionId===args.sessionId)))
        || (!args.choice.startsWith('explicit_') && JSON.stringify(previous)!==JSON.stringify(current.sessions))) throw deny();
      if (!parsePersonalRequest({action:'enqueue',hostId,sessionId:'check',id:intent,text})) throw new BotError('protocol/args-invalid');
      if (epoch !== service.personalEpoch(actor,hostId)) throw deny();
      const destination = taskHash([epoch,workspaceId,args.sessionId ?? null]);
      ledger.personalOpen.reserve(accountId,botId,turnId,destination);
      let sessionId = args.sessionId;
      if (!sessionId) {
        const opened = await service.personal(actor,hostId,{action:'open',botId,workspaceId,requestId:intent},signal,epoch);
        if (!('workspaceId' in opened) || !opened.sessionId) throw deny();
        sessionId = opened.sessionId;
      }
      if (epoch !== service.personalEpoch(actor,hostId)) throw deny();
      ledger.personalOpen.bind(accountId,botId,turnId,destination,sessionId);
      const view = await ledger.personal.request(actor,{action:'enqueue',id:intent,hostId,sessionId,text},signal);
      receipt({hostId,hostName:hostId,workspaceName:redactDshText(workspace.title,160)||workspaceId,sessionId});
      return {sessionId,registered:true,paused:view.paused,state:view.items.find(i=>i.id===intent)?.state ?? 'check_history'};
    },
  });
}

function argsWithoutHost({hostId:_,...rest}:Extract<z.infer<typeof inputSchema>,{action:'workspace'}>) { return rest; }
