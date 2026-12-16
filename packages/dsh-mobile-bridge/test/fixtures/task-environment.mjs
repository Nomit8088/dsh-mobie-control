import { ALL_TASK_ACTIONS } from '../../lib/task-cordis-host.js';

// Non-P2 unit tests supply a synthetic host observation independent of the request payload.
export const coordinates = { projectId:'fixture', versionFamily:'4.5.x', environmentRevision:1, policyRevision:3 };
export async function taskEnvironments(_account, workspace = 'ws_1') {
  return new Map([[workspace, { ...coordinates, identity:'fixture', actions:ALL_TASK_ACTIONS, current:() => true, sessionReady:async () => true }]]);
}
