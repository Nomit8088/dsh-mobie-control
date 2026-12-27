import { ALL_TASK_ACTIONS } from '../../lib/task-cordis-host.js';
import { localWorkspaceEnvironment } from '../../lib/workspace-environment.js';
import { realpathSync } from 'node:fs';

// Non-P2 unit tests supply a synthetic host observation independent of the request payload.
export const coordinates = { projectId:'fixture', versionFamily:'4.5.x', environmentRevision:1, policyRevision:3 };
export async function taskEnvironments(_account, workspace = 'ws_1') {
  return new Map([[workspace, { ...coordinates, identity:'fixture', actions:ALL_TASK_ACTIONS, current:() => true, sessionReady:async () => true }]]);
}

// Match RC1's registry and its host-only, sequenced Session data. Keep identity independent of titles.
export function taskRegistry(workspaces, archived = new Set()) {
  const list = () => [...workspaces.values()];
  const get = id => list().find(w => w.id === id);
  const environment = id => list().find(w => w.defaultEnvironmentId === id);
  return {
    list, get, get archivedSessionIds() { return [...archived]; },
    resolveBySession: sid => list().find(w => w.sessionIds.includes(sid)),
    environments: {
      mainDirectory: id => environment(id)?.resources[0]?.path,
      get: id => environment(id) && { id, resources: environment(id).resources },
    },
  };
}

export function taskWorkspace(id, sessionIds = [], path = realpathSync(process.cwd())) {
  return { id, title: id, sessionIds, defaultEnvironmentId: `env_${id}`, resources: [{kind:'dir',path}] };
}

export function taskSession(id, cwd = realpathSync(process.cwd())) {
  let view;
  return {
    header: { id, cwd },
    states: { workingDirectory: cwd, workingDirectoryHost: null, environment: null },
    readonlyView() {
      return view ??= { getState: key => Object.hasOwn(this.states,key)
        ? {value:this.states[key], meta:{registered:true,error:false,seq:this.seq - 1}} : undefined };
    },
  };
}

export function taskQuery(disk) {
  return { async observeSession(id) {
    const entry = disk.get(id);
    if (!entry?.materialized) throw new Error('absent');
    const session = { ...taskSession(id), ...entry.session, seq: entry.events.length };
    return { source:'prepared',header:session.header, cursor:session.seq - 1, persistedEventCount:session.seq, data:session.readonlyView(), [Symbol.dispose]() {} };
  } };
}

export function taskContext(sessions) {
  const sandboxPolicy = {resolve:({session})=>({workspaceRoot:session?.header.cwd,sessionId:session?.id})};
  return {get:name=>({sessions,sandboxPolicy})[name]};
}

const local = id => localWorkspaceEnvironment(taskRegistry([taskWorkspace('ws1',[id])]),'ws1');
export const taskReadWorkspaces = {
  available: true,
  captureSessionEnvironment: async id => local(id),
  environmentCurrent: (id, env) => local(id)?.identity === env.identity,
};

// Node runs cleanup hooks in registration order. Windows needs SQLite handles closed first.
export function afterTaskHandles(t, cleanup) {
  t.after(() => t.after(cleanup));
}
