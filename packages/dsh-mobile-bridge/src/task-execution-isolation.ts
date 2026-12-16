import { isDeepStrictEqual } from 'node:util';
import type { TaskEnvironment } from './task-environment.ts';
import type { TaskResourceInventory } from './task-resource-adapter.ts';
import type { TaskResourceClaim, TaskResourceClaims, TaskResourceProbe } from './task-resource-claims.ts';

/** Local, authenticated original command coordinates. Never accept a client-supplied proof. */
export interface ExecutionTarget {
  claim: TaskResourceClaim;
  hostId: string; // Bridge host, distinct from the machine ledger id in claim.hostId
  commandId: string;
  workspaceId: string;
  sessionId: string;
  mapRevision: number;
  grantEpoch: number;
  policyRevision: number;
  environmentRevision: number;
  environmentIdentity: string;
}

function complete(target: ExecutionTarget): boolean {
  return [target.hostId, target.commandId, target.workspaceId, target.sessionId, target.environmentIdentity]
    .every(value => typeof value === 'string' && value.trim().length > 0)
    && [target.mapRevision, target.grantEpoch, target.policyRevision, target.environmentRevision]
      .every(value => Number.isSafeInteger(value) && value >= 0);
}

/** Compose with the existing termination probe inside the ledger transaction, including after restart. */
export function executionResourceProbe(probe: TaskResourceProbe, inventory: TaskResourceInventory,
  original: (ownerRunId: string) => ExecutionTarget | undefined): TaskResourceProbe {
  return (claim, phase) => {
    const evidence = probe(claim, phase);
    if (phase === 'acquire') return evidence;
    try {
      const target = original(claim.ownerRunId);
      if (target && complete(target) && isDeepStrictEqual(target.claim, claim) && inventory.matches(claim, target)) return evidence;
    } catch { /* The host journal may not be available during recovery. */ }
    return { ...evidence, inventory: 'unknown' };
  };
}

interface Boundary {
  target: ExecutionTarget;
  executorIdentity: string;
  readOnly: boolean;
  containsDescendants: boolean;
  active: boolean;
}

/** Establish only an inert boundary. No prompt, tool invocation, user data or process launch. */
export interface TaskIsolationAdapter {
  platform: NodeJS.Platform;
  mode: 'synthetic' | 'native';
  establish(target: ExecutionTarget): Boundary | undefined;
  observe(): Boundary | undefined;
}

export interface ExecutionPreflight {
  target: ExecutionTarget;
  action: string;
  tools: readonly string[];
  fileReferenceIds: readonly string[];
  pendingApproval: boolean;
  pendingQuestion: boolean;
  ledger: Pick<TaskResourceClaims, 'checkStart'>;
  inventory: TaskResourceInventory;
  environment: TaskEnvironment;
  /** Revalidate the principal, host, original request, lease, grant and trusted executor identity. */
  authorized(): { target: ExecutionTarget; executorIdentity: string } | undefined;
}

export function taskIsolationCapability(platform: NodeJS.Platform = process.platform) {
  // macOS has observers, but no verified launcher with lifecycle and descendant containment.
  return platform === 'darwin' ? 'unavailable' : 'unsupported';
}

type Decision = {
  state: 'unsupported' | 'unavailable' | 'simulated';
  reason: 'platform' | 'adapter' | 'policy' | 'authority' | 'workspace' | 'claim' | 'establishment' | 'lifecycle' | 'simulation';
  enforceableActions: readonly never[];
};

/** Diagnostic only. No native adapter is trusted by this build, including one claiming success. */
export async function checkTaskExecution(input: ExecutionPreflight, adapter?: TaskIsolationAdapter): Promise<Decision> {
  const denied = (reason: Decision['reason']): Decision => ({ state: 'unavailable', reason, enforceableActions: [] });
  try {
    if (adapter?.mode !== 'synthetic') {
      if (taskIsolationCapability() === 'unsupported') return { state: 'unsupported', reason: 'platform', enforceableActions: [] };
      return denied('adapter');
    }
    if (!process.env.NODE_TEST_CONTEXT || adapter.platform !== process.platform) return denied('adapter');
    const target = structuredClone(input.target);
    if (!complete(target)) return denied('authority');
    const { claim } = target;
    const { environment } = input;
    const directory = claim.resources.find(r => r.kind === 'directory');
    if (!directory || !('path' in directory)) return denied('workspace');
    let executor: string | undefined;
    const check = () => {
      if (input.action !== 'inspect' || !environment.actions.includes('inspect') || input.pendingApproval !== false
        || input.pendingQuestion !== false || !Array.isArray(input.tools) || input.tools.length
        || !Array.isArray(input.fileReferenceIds) || input.fileReferenceIds.length) return denied('policy');
      const current = input.authorized();
      if (!current || !isDeepStrictEqual(current.target, target) || !isDeepStrictEqual(input.target, target)
        || typeof current.executorIdentity !== 'string' || !current.executorIdentity.trim()
        || (executor !== undefined && executor !== current.executorIdentity)) return denied('authority');
      executor = current.executorIdentity;
      if (!input.inventory.matches(claim, target) || environment.identity !== target.environmentIdentity
        || environment.environmentRevision !== target.environmentRevision || environment.policyRevision !== target.policyRevision
        || environment.current(directory.path) !== true) return denied('workspace');
      if (input.ledger.checkStart(claim).state !== 'held') return denied('claim');
    };
    const blocked = check();
    if (blocked) return blocked;
    if (await environment.sessionReady(target.sessionId) !== true) return denied('workspace');
    const changed = check();
    if (changed) return changed;
    const valid = (proof?: Boundary) => proof?.active === true && proof.readOnly === true && proof.containsDescendants === true
      && proof.executorIdentity === executor && isDeepStrictEqual(proof.target, target);
    if (!valid(adapter.establish(structuredClone(target)))) return denied('establishment');
    if (!valid(adapter.observe())) return denied('lifecycle');
    return check() ?? { state: 'simulated', reason: 'simulation', enforceableActions: [] };
  } catch { return denied('adapter'); }
}
