import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { DEFAULT_LIMITS, personalAllows } from '@dsh-mobile/protocol';
import { listenPersonal, personalInterfaces } from '@dsh-mobile/protocol/personal-network';
import { PersonalTargetServer } from '@dsh-mobile/protocol/personal-target';
import { PersonalVpn } from '@dsh-mobile/protocol/personal-vpn';
import { failPersonal } from "./personal-model.js";
export async function generatePersonalTls() {
    // Resolve the physical package, including pnpm junctions inside a Windows sandbox.
    const require = createRequire(import.meta.url);
    const { generate } = require(realpathSync.native(require.resolve('selfsigned')));
    const now = Date.now();
    const pair = await generate([{ name: 'commonName', value: 'Cetus Personal Bot' }], {
        keySize: 2048, algorithm: 'sha256', notBeforeDate: new Date(now - 86_400_000),
        notAfterDate: new Date(now + 3650 * 86_400_000),
        extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
            { name: 'extKeyUsage', serverAuth: true }],
    });
    return { certPem: pair.cert, keyPem: pair.private };
}
export function botScope(node, grant) {
    if (grant !== 'chat' && grant !== 'read' && grant !== 'model')
        failPersonal('protocol/args-invalid');
    return { rules: [{ type: 'bot', id: node.botId, actions: grant === 'read' ? ['bot.read']
                    : grant === 'chat' ? ['bot.read', 'bot.chat'] : ['bot.read', 'bot.chat', 'bot.model'] }] };
}
/** This owner controls exactly one local definition. No platform, HTTP control plane or DSH is composed here. */
export class PersonalBotHost {
    target;
    node;
    chat;
    active;
    closed = false;
    opening = false;
    generation = 0;
    constructor(node, chat, methods, witness) {
        this.node = node;
        this.chat = chat;
        const { keys, botId, nodeId, mainThreadId, ownerId } = node;
        const { policyRev, definitionRev, name } = node.config;
        const check = () => {
            if (this.closed || !this.active)
                failPersonal('authority/unavailable');
            node.recheck(policyRev);
        };
        this.target = new PersonalTargetServer({ identity: keys.identity, store: keys.store, name, sign: keys.sign,
            caps: methods, recheck: check,
            capabilities: ({ scope, witness: saved }) => {
                if (saved !== witness(node) || !personalAllows(scope, 'bot', botId, 'bot.read'))
                    failPersonal('permission/denied');
                return methods.filter(method => {
                    if (method === 'bot/turn/send' || method === 'bot/thread/create')
                        return personalAllows(scope, 'bot', botId, 'bot.chat');
                    if (method.startsWith('bot/model/'))
                        return personalAllows(scope, 'bot', botId, 'bot.model');
                    return true;
                });
            },
            prepare: async (scope) => {
                check();
                if (!personalAllows(scope, 'bot', botId, 'bot.read'))
                    failPersonal('permission/denied');
                return witness(node);
            },
            routes: () => this.active?.vpn.routes() ?? failPersonal('authority/unavailable'),
            context: ({ scope }, caps) => ({ kind: 'bot', targetId: nodeId, ownerRef: ownerId, botId, definitionRev, policyRev,
                activeThreadId: mainThreadId, limits: { maxFrameBytes: DEFAULT_LIMITS.maxFrameBytes },
                ...(scope.validUntil ? { validUntil: scope.validUntil } : {}),
                features: { threadsSummary: caps.includes('bot/thread/list'), turnStatus: caps.includes('bot/turn/status'),
                    recentHistory: caps.includes('bot/history'), modelOptions: caps.includes('bot/model/options') } }),
            open: peer => chat.connect(peer),
        });
    }
    get network() {
        if (!this.active)
            return;
        const { lan, vpn } = this.active;
        return { host: lan.host, port: lan.port, ...vpn.status() };
    }
    async restore() {
        const saved = this.node.listener;
        if (!saved)
            return false;
        try {
            await this.bind(saved.host, saved);
            return true;
        }
        catch {
            return false;
        } // Local revocation and explicit interface selection must remain available.
    }
    enable(host) { return this.bind(host); }
    async bind(host, saved) {
        if (this.closed || this.active || this.opening)
            failPersonal('operation/conflict');
        const rows = personalInterfaces().filter(row => row.host === host);
        if (rows.length !== 1 || (saved && rows[0].fingerprint !== saved.fingerprint))
            failPersonal('permission/denied');
        const { keys, dataDir, nodeId, ownerId, botId } = this.node;
        this.opening = true;
        const generation = ++this.generation;
        let lan, vpn;
        try {
            lan = await listenPersonal({ keys, target: this.target, host, port: saved?.port ?? 0, WebSocketServer,
                lost: () => { if (generation === this.generation)
                    void this.disable().catch(() => { }); } });
            const domain = createHash('sha256').update(JSON.stringify(['bot', nodeId, ownerId, botId])).digest('hex');
            vpn = new PersonalVpn(join(dataDir, 'personal'), keys, this.target, lan, domain, WebSocketServer);
            if (saved)
                await vpn.restore();
            this.node.recheck();
            if (this.closed || generation !== this.generation || lan.fingerprint !== rows[0].fingerprint)
                failPersonal('authority/unavailable');
            try {
                vpn.routes();
            }
            catch { /* A damaged secondary route never opens a backup listener. */ }
            const selection = { host, port: lan.port, fingerprint: lan.fingerprint };
            if (!saved)
                this.node.rememberListener(selection);
            this.active = { lan, vpn };
            return selection;
        }
        catch (error) {
            await Promise.allSettled([lan?.close(), vpn?.close()]);
            throw error;
        }
        finally {
            this.opening = false;
        }
    }
    async selectVpn(host) {
        const current = this.active;
        if (!current)
            failPersonal('authority/unavailable');
        if (!host)
            return current.vpn.disable();
        return current.vpn.enable(host, () => {
            this.node.recheck();
            if (this.active !== current)
                failPersonal('authority/unavailable');
        });
    }
    async issue(grant) {
        if (!this.active)
            failPersonal('authority/unavailable');
        return this.target.invite(this.active.lan.endpoint, botScope(this.node, grant));
    }
    async retire(persist) {
        this.generation++;
        const current = this.active;
        this.active = undefined;
        const invite = this.target.invitationInfo();
        if (invite)
            this.target.cancel(invite.inviteId);
        const closing = [current?.lan.close(), persist ? current?.vpn.disable().finally(() => current.vpn.close()) : current?.vpn.close()];
        try {
            if (persist)
                this.node.rememberListener(undefined);
        }
        finally {
            await Promise.all(closing);
        }
    }
    disable() { return this.retire(true); }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        try {
            await this.retire(false);
        }
        finally {
            try {
                await this.chat.close();
            }
            finally {
                this.target.close();
            }
        }
    }
}
