import { BotError } from '@dsh-mobile/protocol';
import { isDeepStrictEqual } from 'node:util';
import { inboxProviders, inboxSources } from "./read-inbox.js";
import { projectProviders, projectSources } from "./read-project.js";
import { issueProviders, issueSource } from "./read-issues.js";
/** No remote discovery. A lease holds an action binding, never a credential or a prior result. */
export function managedReads(ctx, begin) {
    let receipt;
    const providers = () => {
        ctx.assertAccess();
        const projects = projectProviders(ctx);
        return [...inboxProviders(ctx), ...projects, ...issueProviders(ctx, projects, save => { receipt = save; })];
    };
    const resolve = (id) => {
        const found = providers().filter(p => p.grant.serverId === id);
        if (found.length !== 1)
            throw new BotError('permission/denied');
        return found[0];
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
            if (!isDeepStrictEqual(current.grant, grant) || !grant.actions.includes(action))
                return null;
            const plan = current.plan(action, query, prior);
            if (!plan)
                return null;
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
                            || !isDeepStrictEqual(current.grant, grant))
                            throw new BotError('permission/denied');
                        return current;
                    };
                    const plan = check().plan(action, query, prior);
                    if (!plan)
                        throw new BotError('permission/denied');
                    const result = await plan.execute(stop);
                    check();
                    return result;
                },
                async disconnect() { closed = true; },
            };
        },
    };
}
