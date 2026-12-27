import { WorkspaceService } from '../../dsh-mobile-bridge/lib/workspaces.js';

/** RC1 registry, live Session state and sandbox for the cross-package queue tests. */
export function dispatchWorkspaces(entries) {
  const workspaces = entries.map(([id, session]) => {
    const defaultEnvironmentId = `env-${id}`;
    session.header.id = session.id;
    const values = { environment: { id: defaultEnvironmentId }, workingDirectory: session.header.cwd, workingDirectoryHost: null };
    session.readonlyView = () => ({ getState: key => Object.hasOwn(values, key)
      ? { value: values[key], meta: { registered: true, error: false, seq: session.seq - 1 } } : undefined });
    return { id, defaultEnvironmentId, sessionIds: [session.id] };
  });
  const folders = new Map(entries.map(([id, session]) => [`env-${id}`, session.header.cwd]));
  const registry = {
    list: () => workspaces,
    get: id => workspaces.find(w => w.id === id),
    resolveBySession: id => workspaces.find(w => w.sessionIds.includes(id)),
    archivedSessionIds: [],
    environments: {
      get: id => ({ id, resources: [{ kind: 'dir', path: folders.get(id) }] }),
      mainDirectory: id => folders.get(id),
    },
  };
  const sandboxPolicy = { resolve: ({ session }) => ({ workspaceRoot: session.header.cwd, sessionId: session.id }) };
  const sessions = { get: id => entries.find(([, session]) => session.id === id)?.[1] };
  return new WorkspaceService(registry, undefined, { host: { get: name => ({ sessions, sandboxPolicy })[name] } });
}
