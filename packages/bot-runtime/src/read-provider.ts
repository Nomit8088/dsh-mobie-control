import type { BotAuthenticatedSession } from './admission.ts';
import type { ReadAction, ServiceGrant } from './engine/read-services.ts';
import type { BotWssServerOptions } from './transport.ts';
import { BotError } from '@dsh-mobile/protocol';
import { isDeepStrictEqual } from 'node:util';
import { inboxProviders, inboxSources } from './read-inbox.ts';
import { projectProviders, projectSources } from './read-project.ts';
import { issueProviders, issueSource } from './read-issues.ts';
import type { ReadTrial } from './engine/read-directory.ts';

export type ReadContext = {
  session: BotAuthenticatedSession;
  options: Pick<BotWssServerOptions, 'admission' | 'ledger' | 'connectorAccess' | 'google' | 'mail' | 'appConnections'>;
  assertAccess: () => void;
  watchGrants?: ReadTrial['watchGrants'];
  text: string;
  timeZone: string;
  now: () => number;
  turnId: string;
};
export type ReadEvidence = { serverId: string; service?: string; action: string; text: string };
export type ReadProvider = {
  grant: ServiceGrant & { service: string; aliases?: string[]; usage: string };
  plan: (action: ReadAction, query: string, prior: readonly ReadEvidence[]) => {
    version: string; freshness: string; concurrency?: 1 | 2; resource?: string; historical?: boolean;
    execute: (signal: AbortSignal) => Promise<{ text: string }>;
  } | null;
};

/** No remote discovery. A lease holds an action binding, never a credential or a prior result. */
export function managedReads(ctx: ReadContext, begin: (services: () => ServiceGrant[]) => ReadTrial): ReadTrial {
  let receipt: (() => void) | undefined;
  const providers = () => {
    ctx.assertAccess();
    const projects = projectProviders(ctx);
    return [...inboxProviders(ctx), ...projects, ...issueProviders(ctx, projects, save => { receipt = save; })];
  };
  const resolve = (id: string) => {
    const found = providers().filter(p => p.grant.serverId === id);
    if (found.length !== 1) throw new BotError('permission/denied');
    return found[0]!;
  };
  const trial = begin(() => providers().map(p => p.grant));
  const projects = projectSources(ctx);
  return {
    ...trial,
    watchGrants: ctx.watchGrants,
    sources: [...inboxSources, ...projects, ...projects.filter(p => p.service === 'project').map(p => ({
      ...issueSource, serverId: p.serverId.replace(/^gitlab-/u, 'issues-'), qualifier: p.qualifier,
    }))],
    commit: () => receipt?.(),
    planService(grant, action, query, prior) {
      const current = resolve(grant.serverId);
      if (!isDeepStrictEqual(current.grant, grant) || !grant.actions.includes(action)) return null;
      const plan = current.plan(action, query, prior);
      if (!plan) return null;
      const { execute: _, ...binding } = plan;
      return binding;
    },
    async connectService(id, signal) {
      signal.throwIfAborted();
      const { grant } = resolve(id);
      let closed = false;
      return {
        ...grant,
        async read(action, query, stop, service, prior = []) {
          const check = () => {
            signal.throwIfAborted();
            stop.throwIfAborted();
            const current = resolve(id);
            if (closed || service !== grant.service || !grant.actions.includes(action)
              || !isDeepStrictEqual(current.grant, grant)) throw new BotError('permission/denied');
            return current;
          };
          const plan = check().plan(action, query, prior);
          if (!plan) throw new BotError('permission/denied');
          const result = await plan.execute(stop);
          check();
          return result;
        },
        async disconnect() { closed = true; },
      };
    },
  };
}
