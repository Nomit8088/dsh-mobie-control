import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { BotError, parsePersonalRequest } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { redactDshText } from "../dsh-dispatch.js";
import { matchRelease, targetLanguage, versionLabels } from "../target-language.js";
import { instructionOf, turnIntent } from "../engine/turn-intent.js";
const hostId = z.string().regex(/^h_[a-f0-9]{32}$/u);
const id = z.string().regex(/^[\w.:@+-]{1,256}$/u);
const inputSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('inspect'), hostId }),
    z.strictObject({ action: z.literal('sessions'), hostId, workspaceId: id }),
    z.strictObject({ action: z.literal('workspace'), hostId, mode: z.enum(['register', 'create', 'worktree']),
        name: z.string().min(1).max(96), workspaceId: id.optional() }),
    z.strictObject({ action: z.literal('route'), hostId, workspaceId: id, sessionId: id.optional(),
        choice: z.enum(['only_match', 'explicit_session', 'new_task', 'explicit_new']) }),
]);
export function personalTool(service, actor, signal, original, receipt, targets, gate, checkTurn) {
    const { botId, accountId } = actor;
    const { text, turnId, ledger } = original;
    const intent = taskHash(['personal', accountId, botId, turnId]);
    const inspected = new Map();
    const instruction = instructionOf(text);
    const workspaceAction = turnIntent(instruction) === 'create' && !/会话|session/iu.test(instruction);
    const deny = () => new BotError('dsh/target-changed');
    const schema = gate ? z.union([...inputSchema.options.slice(0, 3),
        z.strictObject({ action: z.literal('route'), targetRef: id })]) : inputSchema;
    async function enqueue(hostId, workspaceId, title, epoch, sessionId, hostName = hostId) {
        if (actor.context?.dispatchConfig === true) {
            throw new BotError('dispatch/config-mismatch', 'personal queue enqueue requires the dispatch-config confirmation sheet');
        }
        if (!parsePersonalRequest({ action: 'enqueue', hostId, sessionId: 'check', id: intent, text }))
            throw new BotError('protocol/args-invalid');
        checkTurn?.();
        if (epoch !== service.personalEpoch(actor, hostId))
            throw deny();
        const destination = taskHash([epoch, workspaceId, sessionId ?? null]);
        ledger.personalOpen.reserve(accountId, botId, turnId, destination);
        if (!sessionId) {
            const opened = await service.personal(actor, hostId, { action: 'open', botId, workspaceId, requestId: intent }, signal, epoch);
            if (!('workspaceId' in opened) || opened.workspaceId !== workspaceId || !opened.sessionId)
                throw deny();
            sessionId = opened.sessionId;
        }
        checkTurn?.();
        if (epoch !== service.personalEpoch(actor, hostId))
            throw deny();
        ledger.personalOpen.bind(accountId, botId, turnId, destination, sessionId);
        const source = ledger.getTurnById?.(turnId);
        const origin = source && source.botId === botId && source.accountId === accountId && source.threadId === actor.scope.threadId
            ? turnId : undefined;
        const view = await ledger.personal.request(actor, { action: 'enqueue', id: intent, hostId, sessionId, text }, signal, origin);
        receipt({ hostId, hostName, workspaceName: redactDshText(title, 160) || workspaceId, sessionId });
        return { sessionId, registered: true, paused: view.paused, state: view.items.find(i => i.id === intent)?.state ?? 'check_history' };
    }
    return createTool({ id: 'bot_dsh_personal', inputSchema: schema,
        requireApproval: args => 'targetRef' in args && !!gate?.needsApproval(),
        beforeApproval: async (args) => {
            try {
                if (!gate || !('targetRef' in args))
                    throw deny();
                await gate.before(args);
            }
            catch {
                return { proceed: false, output: { code: 'dsh/target-changed' } };
            }
        },
        description: `For personal DSH work requested by the current user only. Read list_hosts first. Inspect authorized hosts and sessions before routing. Respect explicit machine, project, version and session, then continuity and verified context. Ask about ambiguity. Use the default workspace for general work. For new tasks open a new session. For continuation use the one matching existing session. Register or create only the requested project. Prefer a standalone worktree for parallel writes. Never switch hosts on failure. Route sends only this user's original message once. Report queued separately from delivered and finished. Do not retry unknown outcomes.`,
        execute: async (args, context) => {
            signal.throwIfAborted();
            if ('targetRef' in args) {
                if (!gate)
                    throw deny();
                const target = await gate.verify(args.targetRef);
                if (!target.epoch)
                    throw deny();
                checkTurn?.();
                gate.claim(args, context?.agent?.toolCallId);
                return enqueue(target.hostId, target.workspaceId, target.workspaceName, target.epoch, target.sessionId, target.hostName);
            }
            const { hostId } = args;
            const epoch = service.personalEpoch(actor, hostId);
            if (args.action === 'inspect') {
                const info = await service.personal(actor, hostId, { action: 'discover', botId }, signal, epoch);
                if (!('personal' in info) || !info.personal)
                    throw deny();
                if (workspaceAction && targets) {
                    const { revision, workspaces } = await targets.workspaceSnapshot(hostId);
                    inspected.set(hostId, { epoch, workspaces, revision, incomplete: false, sessions: new Map() });
                    return { ...info, hostId, workspaces };
                }
                const page = await service.read(actor, { action: 'list_workspaces', hostId }, signal);
                inspected.set(hostId, { epoch, workspaces: page.workspaces, incomplete: !!(page.hasMore || page.truncated), sessions: new Map() });
                return { ...info, ...page };
            }
            const host = inspected.get(hostId);
            if (!host || host.epoch !== epoch)
                throw deny();
            const workspace = host.workspaces.find(w => w.workspaceId === args.workspaceId);
            if (args.action === 'workspace') {
                if (!targets || !host.revision || host.incomplete || (args.mode === 'worktree' ? !workspace : !!args.workspaceId))
                    throw deny();
                if ((await targets.workspaceSnapshot(hostId, args)).revision !== host.revision)
                    throw deny();
                targets.assertCurrent();
                if (epoch !== service.personalEpoch(actor, hostId))
                    throw deny();
                ledger.personalOpen.reserve(accountId, botId, `workspace:${turnId}`, epoch);
                const result = await service.personal(actor, hostId, { ...argsWithoutHost(args), botId }, signal, epoch);
                if (!('workspaceId' in result))
                    throw deny();
                inspected.delete(hostId);
                return { ...result, next: 'inspect' };
            }
            if (!workspace)
                throw deny();
            const { workspaceId } = workspace;
            const current = await service.read(actor, { action: 'list_sessions', hostId, workspaceId }, signal);
            if (current.sessions.some(s => s.workspaceId !== workspaceId))
                throw deny();
            if (args.action === 'sessions') {
                const { requested } = targetLanguage(text);
                host.sessions.set(workspaceId, current);
                return { ...current, requestedVersions: [...new Set(requested.filter(r => !r.excluded).map(r => r.value))] };
            }
            const previous = host.sessions.get(workspaceId);
            const fresh = args.choice === 'new_task' || args.choice === 'explicit_new';
            if (gate || !previous || fresh === !!args.sessionId || host.incomplete || previous.truncated || current.truncated
                || previous.hasMore || current.hasMore || JSON.stringify(previous.sessions) !== JSON.stringify(current.sessions))
                throw deny();
            const selected = current.sessions.find(s => s.sessionId === args.sessionId);
            if (!fresh && (!selected || !previous.sessions.some(s => s.sessionId === selected.sessionId && s.title === selected.title)))
                throw deny();
            const page = await service.read(actor, { action: 'list_workspaces', hostId }, signal);
            if (page.hasMore || page.truncated || !page.workspaces.some(w => w.workspaceId === workspaceId && w.title === workspace.title))
                throw deny();
            // Engine turns use the full directory and the same decision as aggregate and ordinary dispatch.
            if (!targets) {
                const { requested } = targetLanguage(text);
                const labels = versionLabels(workspace.title);
                const matches = (s) => matchRelease(requested, [...labels, ...versionLabels(s?.title ?? '')]);
                if (!matches(selected) || (args.choice === 'only_match' && current.sessions.filter(matches).length !== 1))
                    throw deny();
            }
            const bound = await targets?.verifyLegacy({ hostId, workspaceId, sessionId: args.sessionId });
            if (bound && (bound.epoch !== epoch || bound.workspaceName !== workspace.title || bound.sessionName !== selected?.title))
                throw deny();
            return enqueue(hostId, workspaceId, workspace.title, epoch, args.sessionId, bound?.hostName);
        },
    });
}
function argsWithoutHost({ hostId: _, ...rest }) { return rest; }
