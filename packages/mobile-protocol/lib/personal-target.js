/** Node-only endpoint shared by the two targets. No host owner credential crosses this boundary. */
import { createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { encodePersonalInvite, parsePersonalScope, personalHash, PERSONAL_INVITE_MS } from "./personal-access.js";
import { isPersonalError, parsePersonalHandshake, personalConnectTranscript, personalPairTranscript, personalProofText, personalShortCode, personalRevocationText } from "./personal-handshake.js";
import { parsePersonalRpc, PERSONAL_METHODS } from "./personal-rpc.js";
import { dispatchPersonal } from "./personal-dispatch.js";
import { personalRoutesText } from "./personal-routes.js";
const random = (n = 16) => randomBytes(n).toString('base64url');
const error = (code) => Object.assign(new Error(code), { code });
function codeOf(cause, fallback) {
    const code = cause?.code;
    return isPersonalError(code) ? code : fallback;
}
function verifyDevice(deviceKey, text, signature) {
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: deviceKey }, format: 'jwk' });
    if (!verify(null, Buffer.from(text), publicKey, Buffer.from(signature, 'base64url')))
        throw error('auth/invalid');
}
export class PersonalTargetServer {
    options;
    bootId = random();
    now;
    active = new Map();
    channels = new Set();
    invitation;
    revision = 0;
    stopped = false;
    constructor(options) {
        this.options = options;
        this.now = options.monotonic ?? (() => performance.now());
    }
    recheck() {
        if (this.stopped)
            throw error('authority/unavailable');
        this.options.recheck();
    }
    async invite(endpoint, raw) {
        this.recheck();
        const revision = ++this.revision;
        this.drop('pair/cancelled');
        const { identity, name } = this.options;
        const scope = parsePersonalScope(raw, identity.kind);
        if (!scope || (scope.validUntil ?? Infinity) <= Date.now())
            throw error('permission/denied');
        const witness = await this.options.prepare(scope);
        this.recheck();
        if (revision !== this.revision)
            throw error('pair/cancelled');
        const data = { v: 1, ...identity, name, endpoint, inviteId: random(), scopeHash: personalHash(scope),
            scopeHint: { actions: [...new Set(scope.rules.flatMap(r => r.actions))].sort(), resources: scope.rules.length },
            expiresAt: Date.now() + PERSONAL_INVITE_MS };
        const invite = { ...data, secret: random(32) };
        encodePersonalInvite(invite);
        const timer = setTimeout(() => this.cancel(data.inviteId, 'pair/expired'), PERSONAL_INVITE_MS);
        timer.unref();
        this.invitation = { data: structuredClone(data), digest: Buffer.from(personalHash(invite), 'base64url'),
            scope, witness, deadline: this.now() + PERSONAL_INVITE_MS, timer, failures: 0 };
        return invite;
    }
    drop(code) {
        const invite = this.invitation;
        if (!invite)
            return;
        this.invitation = undefined;
        clearTimeout(invite.timer);
        if (code)
            invite.applicant?.reject(code);
    }
    cancel(inviteId, code = 'pair/cancelled') {
        if (this.invitation?.data.inviteId === inviteId)
            this.drop(code);
    }
    current() {
        if (this.invitation && this.now() >= this.invitation.deadline)
            this.drop('pair/expired');
        return this.invitation;
    }
    invitationInfo() {
        const invite = this.current();
        if (!invite)
            return;
        const { inviteId, expiresAt } = invite.data;
        return { inviteId, expiresAt, scope: structuredClone(invite.scope) };
    }
    pending() {
        const applicant = this.current()?.applicant;
        if (!applicant)
            return;
        const { inviteId, bindingId, deviceName, expiresAt } = applicant.transcript;
        return { inviteId, bindingId, deviceName, expiresAt, shortCode: personalShortCode(applicant.transcript),
            phoneOK: !!applicant.deviceProof, ownerOK: applicant.ownerOK };
    }
    devices() {
        return this.options.store.list().map(({ bindingId, deviceName, grantRev, scope, createdAt }) => ({ bindingId, deviceName, grantRev, scope, createdAt }));
    }
    /** Local owner side of the first-message check. Never expose a prompt, host ID or cross-device receipt. */
    messageReceipt(bindingId, grantRev, operationId) {
        this.recheck();
        const result = this.options.store.lookup(bindingId, grantRev, operationId);
        if ('method' in result && result.method === 'session/send'
            && (result.status === 'accepted' || result.status === 'not_dispatched'))
            return result.status;
        return 'unknown';
    }
    async decide(inviteId, bindingId, decision, ownerCheck) {
        const invite = this.current();
        const applicant = invite?.applicant;
        if (!applicant || !invite || invite.data.inviteId !== inviteId || applicant.transcript.bindingId !== bindingId)
            throw error('pair/invalid');
        if (decision !== 'allow')
            return this.drop('pair/denied');
        this.recheck();
        applicant.ownerOK = true;
        applicant.ownerCheck = ownerCheck;
        await this.commit(invite, applicant);
    }
    async commit(invite, applicant) {
        const { transcript, targetProof, deviceProof } = applicant;
        if (!deviceProof || !applicant.ownerOK || invite.committing)
            return;
        invite.committing = true;
        try {
            const witness = await this.options.prepare(invite.scope);
            this.recheck();
            if (this.current() !== invite || invite.applicant !== applicant)
                throw error('pair/cancelled');
            if (witness !== invite.witness || (invite.scope.validUntil ?? Infinity) <= Date.now())
                throw error('permission/denied');
            const { bindingId, deviceKey, deviceName, scopeHash } = transcript;
            const result = { t: 'pair/accepted', bindingId, grantRev: 1, scopeHash };
            const proof = this.options.sign(personalProofText(transcript, { targetProof, decision: 'allow' }, { deviceProof, result }));
            applicant.ownerCheck?.();
            this.options.store.bind({ bindingId, deviceKey, deviceName, scope: invite.scope, witness });
            this.drop();
            applicant.accept({ ...result, proof });
        }
        catch (cause) {
            if (this.invitation === invite)
                this.drop(codeOf(cause, 'storage/unavailable'));
            throw cause;
        }
    }
    revoke(bindingId, expectedRev) {
        try {
            this.options.store.revoke(bindingId, expectedRev);
        }
        finally {
            this.active.get(bindingId)?.(4001);
        }
    }
    async replace(bindingId, expectedRev, raw, ownerCheck) {
        this.drop('pair/cancelled');
        const scope = parsePersonalScope(raw, this.options.identity.kind);
        if (!scope)
            throw error('permission/denied');
        const witness = await this.options.prepare(scope);
        this.recheck();
        ownerCheck?.();
        try {
            this.options.store.replace(bindingId, expectedRev, scope, witness);
        }
        finally {
            this.active.get(bindingId)?.(4001);
        }
    }
    close() {
        if (this.stopped)
            return;
        this.stopped = true;
        try {
            this.drop('pair/cancelled');
        }
        finally {
            for (const close of this.channels) {
                try {
                    close(4009);
                }
                catch { /* One failed socket must not retain other sessions or the exclusive lock. */ }
            }
            this.options.store.close();
        }
    }
    /** One protocol per physical socket, with at most one in-flight handshake step. */
    attach(flow, wire) {
        this.recheck();
        const { identity, store } = this.options;
        let ended = false, processing = false;
        let applicant;
        let challenge;
        let peer, business;
        const detach = () => {
            if (ended)
                return;
            ended = true;
            this.channels.delete(close);
            if (applicant && this.invitation?.applicant === applicant)
                this.drop();
            if (peer && this.active.get(peer.bindingId) === close)
                this.active.delete(peer.bindingId);
            try {
                business?.close();
            }
            catch { /* The peer is already fenced. Transport retirement must still complete. */ }
        };
        const revoked = (bindingId, phoneNonce) => ({ t: 'connect/rejected', code: 'auth/binding-revoked',
            revokedProof: this.options.sign(personalRevocationText(identity, bindingId, phoneNonce)) });
        const close = (code, notifyRevocation = true) => {
            if (ended)
                return;
            const original = challenge?.transcript;
            detach();
            try {
                if (notifyRevocation && code === 4001 && peer && original && store.isRevoked(original.bindingId)) {
                    wire.send(revoked(original.bindingId, original.phoneNonce));
                }
            }
            catch { /* Reconnect can obtain a fresh proof from the persisted tombstone. */ }
            finally {
                wire.close(code);
            }
        };
        this.channels.add(close);
        const reject = (code) => {
            if (ended)
                return;
            try {
                wire.send({ t: `${flow}/rejected`, code });
            }
            catch { /* The caller may have gone away before expiry or denial. */ }
            finally {
                close(code === 'auth/binding-revoked' ? 4001 : 4003);
            }
        };
        const pair = async (frame) => {
            const invite = this.current();
            if (!invite)
                throw error('pair/expired');
            if (!applicant && frame.t === 'pair/open') {
                const data = { ...invite.data, secret: frame.secret };
                if (frame.inviteId !== data.inviteId || frame.targetId !== identity.targetId || frame.kind !== identity.kind
                    || !timingSafeEqual(Buffer.from(personalHash(data), 'base64url'), invite.digest)) {
                    if (!invite.applicant && ++invite.failures >= 8)
                        this.drop();
                    throw error('pair/invalid');
                }
                if (invite.applicant)
                    throw error('pair/busy');
                const fields = { t: 'pair/challenge', bindingId: random(), targetNonce: random(32), bootId: this.bootId,
                    scopeHash: data.scopeHash, expiresAt: data.expiresAt };
                const transcript = personalPairTranscript(data, frame, fields);
                const targetProof = this.options.sign(personalProofText(transcript));
                invite.applicant = applicant = { transcript, targetProof, ownerOK: false, reject,
                    accept: result => { try {
                        wire.send(result);
                    }
                    finally {
                        close(1000);
                    } } };
                wire.send({ ...fields, proof: targetProof });
                return;
            }
            if (!applicant || invite.applicant !== applicant || frame.t !== 'pair/confirm' || applicant.deviceProof
                || applicant.transcript.bindingId !== frame.bindingId)
                throw error('pair/invalid');
            const { transcript, targetProof } = applicant;
            verifyDevice(transcript.deviceKey, personalProofText(transcript, { targetProof, decision: frame.decision }), frame.proof);
            if (frame.decision !== 'allow')
                return this.drop('pair/denied');
            applicant.deviceProof = frame.proof;
            await this.commit(invite, applicant);
        };
        const grant = (id, rev) => {
            this.recheck();
            const binding = store.get(id);
            if (!binding || (rev !== undefined && binding.grantRev !== rev))
                throw error('auth/binding-revoked');
            if ((binding.scope.validUntil ?? Infinity) <= Date.now())
                throw error('auth/expired');
            return binding;
        };
        const connect = async (frame) => {
            if (!challenge && frame.t === 'connect/open' && frame.kind === identity.kind && frame.targetId === identity.targetId) {
                if (store.isRevoked(frame.bindingId)) {
                    try {
                        wire.send(revoked(frame.bindingId, frame.phoneNonce));
                    }
                    finally {
                        close(4001);
                    }
                    return;
                }
                const binding = grant(frame.bindingId);
                const offered = this.options.capabilities?.(binding) ?? this.options.caps;
                const supported = new Set([...offered, 'personal/operation/get', 'personal/device/unbind']);
                if (this.options.routes)
                    supported.add('personal/routes/get');
                const caps = frame.caps.filter(c => supported.has(c) && PERSONAL_METHODS[identity.kind].includes(c));
                const required = identity.kind === 'workbench' ? ['session/list/page'] : ['bot/thread/list', 'bot/turn/status'];
                if (!caps.includes('personal/operation/get') || !required.every(c => caps.includes(c)))
                    throw error('protocol/incompatible');
                const fields = { t: 'connect/challenge', bootId: this.bootId, connectionId: random(), targetNonce: random(32),
                    grantRev: binding.grantRev, caps };
                const transcript = personalConnectTranscript(identity, binding.deviceKey, frame, fields);
                const targetProof = this.options.sign(personalProofText(transcript));
                challenge = { transcript, targetProof };
                wire.send({ ...fields, proof: targetProof });
                return;
            }
            if (!challenge || frame.t !== 'connect/prove' || frame.connectionId !== challenge.transcript.connectionId)
                throw error('auth/invalid');
            const { transcript, targetProof } = challenge;
            const { bindingId, grantRev, caps, connectionId } = transcript;
            const decision = { targetProof, decision: 'allow' };
            verifyDevice(transcript.deviceKey, personalProofText(transcript, decision), frame.proof);
            const binding = grant(bindingId, grantRev);
            if (binding.deviceKey !== transcript.deviceKey)
                throw error('auth/invalid');
            this.active.get(bindingId)?.(4005);
            this.active.set(bindingId, close);
            const recheck = () => {
                if (ended || this.active.get(bindingId) !== close || grant(bindingId, grantRev).deviceKey !== transcript.deviceKey)
                    throw error('auth/invalid');
            };
            let ready = false;
            peer = { ...binding, connectionId, caps, recheck, emit: event => {
                    if (!ready || ended)
                        return;
                    try {
                        recheck();
                        wire.send(event);
                    }
                    catch {
                        close(4001);
                    }
                }, created: () => { recheck(); return store.created(bindingId, grantRev); },
                commitCreated: (op, id, witness) => { recheck(); store.mark(bindingId, grantRev, op, 'completed', id, witness); },
                settleTurn: (op, turnId, status) => {
                    recheck();
                    const current = store.lookup(bindingId, grantRev, op);
                    if (identity.kind !== 'bot' || !('method' in current) || current.method !== 'bot/turn/send'
                        || current.resultId !== turnId)
                        throw error('operation/conflict');
                    if (current.status !== status)
                        store.mark(bindingId, grantRev, op, status, turnId);
                } };
            const opened = await this.options.open(peer);
            if (ended) {
                opened.close();
                return;
            }
            business = opened;
            recheck();
            const context = this.options.context(binding, caps);
            const result = { t: 'connect/accepted', connectionId, grantRev, caps, scopeHash: personalHash(binding.scope), context };
            const proof = this.options.sign(personalProofText(transcript, decision, { deviceProof: frame.proof, result }));
            const accepted = { ...result, proof };
            if (!parsePersonalHandshake(accepted) || context.kind !== identity.kind || context.targetId !== identity.targetId
                || context.validUntil !== binding.scope.validUntil)
                throw error('auth/invalid');
            wire.send(accepted);
            ready = true;
        };
        const request = async (req, verified, service) => {
            try {
                verified.recheck();
                if (!verified.caps.includes(req.method))
                    throw error('capability/unavailable');
                if (req.method === 'personal/routes/get') {
                    const result = this.options.routes?.();
                    if (!result)
                        throw error('capability/unavailable');
                    const { bindingId, grantRev, connectionId } = verified;
                    const proof = this.options.sign(personalRoutesText({ ...identity, bindingId, grantRev, connectionId }, result));
                    verified.recheck();
                    wire.send({ t: 'res', id: req.id, ok: true, value: { ...result, proof } });
                    return;
                }
                const value = await dispatchPersonal(store, verified, service, req);
                if (req.method === 'personal/device/unbind') {
                    // This phone reserved its own removal before sending. Its RPC receipt is the sole final frame.
                    if (!ended)
                        wire.send({ t: 'res', id: req.id, ok: true, value });
                    close(4001, false);
                    return;
                }
                verified.recheck();
                wire.send({ t: 'res', id: req.id, ok: true, value });
            }
            catch (cause) {
                if (ended)
                    return;
                try {
                    verified.recheck();
                }
                catch {
                    close(4001);
                    return;
                }
                wire.send({ t: 'res', id: req.id, ok: false, error: { code: codeOf(cause, 'authority/unavailable') } });
            }
        };
        const inflight = new Set();
        const receive = async (value) => {
            if (ended)
                return;
            if (processing)
                return close(4002);
            if (business && peer) {
                const req = parsePersonalRpc(value, identity.kind);
                if (!req || inflight.has(req.id) || inflight.size >= 16)
                    return close(4002);
                inflight.add(req.id);
                try {
                    await request(req, peer, business);
                }
                finally {
                    inflight.delete(req.id);
                }
                return;
            }
            processing = true;
            try {
                this.recheck();
                const frame = parsePersonalHandshake(value);
                if (!frame)
                    throw error('protocol/bad-frame');
                if (flow === 'pair')
                    await pair(frame);
                else
                    await connect(frame);
            }
            catch (cause) {
                reject(codeOf(cause, 'auth/invalid'));
            }
            finally {
                processing = false;
            }
        };
        return { receive, detach };
    }
}
