import { randomInt } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { renderSVG } from 'uqr';
import { DEFAULT_LIMITS, encodePersonalInvite, isPersonalId, isPersonalKey, isPersonalLanHost, isPersonalName, isPersonalOperationId, isPersonalVpnHost,
  parsePersonalScope, platformCanonicalJson, platformExact, type PersonalErrorCode, type PersonalScope } from '@dsh-mobile/protocol';
import { listenPersonal, personalInterfaces, personalKeys, writePersonalFile, type PersonalKeys, type PersonalListener } from '@dsh-mobile/protocol/personal-network';
import { PersonalTargetServer } from '@dsh-mobile/protocol/personal-target';
import type { Bridge } from './bridge.ts';
import type { PersonalDomain } from './personal-domain.ts';
import { isPersonalRetired, personalTransitionStatus, releasePersonalDomain } from './personal-transition.ts';
import { createWorkbench, prepareWorkbench, workbenchCaps, workbenchCatalog } from './personal-workbench.ts';
import { PersonalVpn } from '@dsh-mobile/protocol/personal-vpn';
import { generateTlsMaterial } from './tls.ts';

type Deps = ReturnType<Bridge['personalDependencies']>;
type Check = () => void;
type Route = { host: string; port: number; fingerprint: string; targetId: string; domain: string };
function fail(code: PersonalErrorCode): never { throw Object.assign(new Error(code), { code }); }
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
const address = (v: unknown) => typeof v === 'string' && isPersonalLanHost(v);
const scope = (v: unknown) => !!parsePersonalScope(v, 'workbench');
const binding = { bindingId: isPersonalId, expectedRev: positive };
const commands: Record<string, Record<string, (v: unknown) => boolean>> = {
  status: {}, enable: { host: address }, disable: {}, invite: { host: address, scope }, cancel: { inviteId: isPersonalId },
  watch: { inviteId: isPersonalId },
  decide: { inviteId: isPersonalId, bindingId: isPersonalId, decision: v => v === 'allow' || v === 'deny' },
  revoke: binding, replace: { ...binding, scope },
  vpnEnable: { host: v => typeof v === 'string' && isPersonalVpnHost(v) }, vpnDisable: {},
  release: { confirm: value => value === 'retire-personal' },
  receipt: { ...binding, operationId: isPersonalOperationId },
};

/** Only an explicit owner action can persist a restartable listener. State and authority are separate. */
export class PersonalService {
  private readonly deps: Deps;
  private readonly name: string;
  private readonly directory: string;
  private readonly preference: string;
  private revision = randomInt(1, 2 ** 40);
  private current?: { target: PersonalTargetServer; domain: PersonalDomain; listener: PersonalListener; vpn: PersonalVpn };
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: Deps, name: string) {
    this.deps = deps;
    this.name = isPersonalName(name) ? name : 'DSH';
    this.directory = join(deps.dataDir, 'personal');
    this.preference = join(this.directory, 'listener.json');
  }

  private keys(create: boolean) {
    if (!create && !lstatSync(this.directory, { throwIfNoEntry: false })) fail('storage/unavailable');
    return personalKeys(this.directory, 'workbench', async () => {
      if (!create) fail('storage/unavailable');
      return (await generateTlsMaterial(this.name, [])).material;
    });
  }

  private remember(route: Route | null) {
    try {
      writePersonalFile(this.preference, JSON.stringify(route));
    } catch { fail('storage/unavailable'); }
  }

  async restore() {
    if (this.closed || this.current || !lstatSync(this.directory, { throwIfNoEntry: false })) return;
    const stat = lstatSync(this.preference, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 2048) return;
    try {
      const source = readFileSync(this.preference, 'utf8');
      const saved: Route = JSON.parse(source);
      if (JSON.stringify(saved) !== source || !platformExact(saved, {
        host: address, port: n => positive(n) && Number(n) <= 65535, fingerprint: isPersonalKey, targetId: isPersonalId,
        domain: v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v),
      })) return;
      await this.enable(saved.host, () => {}, saved);
    } catch { /* The owner can still revoke while offline. Never select a replacement network automatically. */ }
  }

  private async enable(host: string, check: Check, saved?: Route) {
    const rows = personalInterfaces().filter(item => item.host === host);
    if (rows.length !== 1 || (saved && saved.fingerprint !== rows[0].fingerprint)) fail('authority/unavailable');
    const domain = await this.deps.domain();
    check();
    if (saved && domain.digest !== saved.domain) fail('permission/denied');
    if (this.current) {
      this.current.domain.recheck();
      if (this.current.listener.host !== host || this.current.listener.fingerprint !== rows[0].fingerprint) fail('operation/conflict');
      return this.current;
    }
    const keys = await this.keys(!saved);
    let listener: PersonalListener | undefined;
    let target: PersonalTargetServer | undefined;
    let vpn: PersonalVpn | undefined;
    let lost = false;
    try {
      if (this.closed || (saved && saved.targetId !== keys.identity.targetId)) fail('permission/denied');
      domain.recheck();
      check();
      await domain.reserve?.(keys.identity);
      domain.recheck();
      check();
      target = this.createTarget(keys, domain);
      listener = await listenPersonal({ keys, target, host, port: saved?.port ?? 0, WebSocketServer,
        lost: () => {
          lost = true;
          if (this.current?.target !== target) return;
          this.revision++;
          const stopping = this.disable(true).catch(() => {});
          this.queue = Promise.allSettled([this.queue, stopping]);
        } });
      vpn = new PersonalVpn(this.directory, keys, target, listener, domain.digest, WebSocketServer);
      if (saved) await vpn.restore();
      check();
      domain.recheck();
      if (lost || this.closed || listener.fingerprint !== rows[0].fingerprint) fail('authority/unavailable');
      try { vpn.routes(); } catch { /* Optional route evidence can fail independently of the LAN. */ }
      this.deps.enableLocal?.();
      if (!saved) this.remember({ host, port: listener.port, fingerprint: listener.fingerprint, targetId: keys.identity.targetId, domain: domain.digest });
      return this.current = { target, domain, listener, vpn };
    } catch (cause) {
      try { target?.close(); } finally {
        keys.store.close();
        await Promise.allSettled([listener?.close(), vpn?.close(), this.deps.disableLocal?.()]);
      }
      throw cause;
    }
  }

  private createTarget(keys: PersonalKeys, domain: PersonalDomain) {
    const deps = this.deps;
    return new PersonalTargetServer({ identity: keys.identity, sign: keys.sign, store: keys.store, name: this.name,
      get caps() { return workbenchCaps(deps); },
      capabilities: ({ scope }) => {
        const actions = new Set(scope.rules.flatMap(rule => rule.actions));
        const approval = actions.has('pending.approval'), answer = actions.has('pending.question');
        return workbenchCaps(deps).filter(method => {
          if (method === 'session/send') return actions.has('session.send') || actions.has('session.create');
          if (method === 'session/create') return actions.has('session.create');
          if (method.startsWith('file/')) return actions.has('file.read');
          if (method === 'pending/list') return approval || answer;
          if (method === 'approval/respond') return approval;
          if (method === 'question/respond') return answer;
          return true;
        });
      },
      routes: () => this.current?.vpn.routes() ?? fail('authority/unavailable'),
      recheck: () => {
        if (this.closed || this.current?.domain !== domain) fail('permission/denied');
        domain.recheck();
      },
      prepare: scope => prepareWorkbench(this.deps, scope),
      context: ({ scope }, caps) => ({ kind: 'workbench', targetId: keys.identity.targetId, ownerRef: keys.ownerRef,
        limits: { maxFrameBytes: DEFAULT_LIMITS.maxFrameBytes },
        ...(scope.validUntil !== undefined ? { validUntil: scope.validUntil } : {}),
        workspaceIds: caps.includes('session/create') ? scope.rules.filter(r => r.type === 'workspace').map(r => r.id) : [] }),
      open: peer => createWorkbench(this.deps, peer),
    });
  }

  private retired() { return !!this.deps.ctx && isPersonalRetired(this.deps.ctx, this.deps.dataDir); }

  private async disable(persist: boolean) {
    const active = this.current;
    this.current = undefined;
    persist = persist && !this.retired();
    try {
      try { active?.target.close(); } finally {
        if (persist && lstatSync(this.directory, { throwIfNoEntry: false })?.isDirectory()) this.remember(null);
      }
    } finally {
      if (active) await Promise.all([active.listener.close(), this.deps.disableLocal?.(),
        persist ? active.vpn.disable().finally(() => active.vpn.close()) : active.vpn.close()]);
    }
  }

  private async offline<T>(run: (keys: PersonalKeys) => T) {
    if (this.retired()) fail('permission/denied');
    const keys = await this.keys(false);
    try {
      if (this.retired()) fail('permission/denied');
      return run(keys);
    } finally { keys.store.close(); }
  }

  private async status(svg?: string) {
    let catalog: Awaited<ReturnType<typeof workbenchCatalog>> = { sessions: [], workspaces: [] };
    const transition = this.current || !this.deps.ctx ? undefined : await personalTransitionStatus(this.deps.ctx, this.deps.dataDir);
    if (transition === 'released' || this.retired()) {
      if (this.current) await this.disable(false);
      return { revision: this.revision, transition, enabled: false, blocked: true, addresses: [], devices: [], ...catalog };
    }
    let blocked = false;
    try {
      this.current?.domain.recheck();
      catalog = await workbenchCatalog(this.deps);
    } catch {
      blocked = true;
      if (this.current) await this.disable(true);
    }
    const target = this.current?.target, listener = this.current?.listener;
    const devices = target ? target.devices() : !lstatSync(this.directory, { throwIfNoEntry: false }) ? []
      : await this.offline(keys => keys.store.list().map(({ bindingId, grantRev, scope, deviceName, createdAt }) =>
        ({ bindingId, grantRev, scope, deviceName, createdAt })));
    const invite = target?.invitationInfo();
    return { revision: this.revision, transition, enabled: !!listener, blocked, addresses: personalInterfaces().map(a => a.host),
      ...this.current?.vpn.status(),
      host: listener?.host, port: listener?.port, devices, ...catalog, pending: target?.pending(), invite: invite && { ...invite, svg } };
  }

  execute(input: unknown, guard: Check = () => {}) {
    const run = this.queue.then(async () => {
      const check = () => { if (this.closed) fail('authority/unavailable'); guard(); };
      check();
      const command = JSON.parse(platformCanonicalJson(input));
      const action = command?.action;
      if (typeof action !== 'string' || !Object.hasOwn(commands, action) || !platformExact(command, {
        action: a => a === action, ...(action === 'status' ? {} : { revision: positive }), ...commands[action],
      })) fail('protocol/args-invalid');
      if (action !== 'status' && command.revision !== this.revision) fail('operation/conflict');
      if (action !== 'status' && this.retired()) fail('permission/denied');
      const { host, bindingId, expectedRev, inviteId } = command;
      const scope = command.scope as PersonalScope;
      let svg: string | undefined;
      const target = this.current?.target;
      switch (action) {
        case 'status': break;
        case 'watch': {
          // No history enumeration or new QR on a timer. Refresh the catalog when the invitation ends.
          if (!target || !this.current) fail('operation/conflict');
          try { this.current.domain.recheck(); }
          catch (cause) { await this.disable(true); throw cause; }
          const invite = target.invitationInfo();
          if (invite && invite.inviteId !== inviteId) fail('operation/conflict');
          check();
          return { revision: this.revision, inviteId, active: !!invite, pending: target.pending() };
        }
        case 'receipt': {
          if (!target) fail('authority/unavailable');
          const receipt = target.messageReceipt(bindingId, expectedRev, command.operationId);
          check();
          return { receipt };
        }
        case 'enable': await this.enable(host, check); break;
        case 'disable': await this.disable(true); break;
        case 'release':
          if (target || !this.deps.ctx) fail('operation/conflict');
          await releasePersonalDomain(this.deps.ctx, this.deps.dataDir, check);
          break;
        case 'vpnEnable': {
          const active = this.current;
          if (!active) fail('authority/unavailable');
          await active.vpn.enable(host, () => { check(); active.domain.recheck(); if (this.current !== active) fail('permission/denied'); });
          break;
        }
        case 'vpnDisable': await this.current?.vpn.disable(); break;
        case 'invite': {
          // Invalid grants must not create an identity or start listening.
          await prepareWorkbench(this.deps, scope);
          check();
          const active = await this.enable(host, check);
          const invite = await active.target.invite(active.listener.endpoint, scope);
          try {
            check();
            svg = renderSVG(encodePersonalInvite(invite), { ecc: 'M', border: 4, pixelSize: 4 });
          } catch (cause) { active.target.cancel(invite.inviteId); throw cause; }
          break;
        }
        case 'revoke':
          if (target) target.revoke(bindingId, expectedRev);
          else await this.offline(keys => { check(); keys.store.revoke(bindingId, expectedRev); });
          break;
        case 'cancel': target?.cancel(inviteId); break;
        case 'decide':
          if (!target) fail('pair/expired');
          await target.decide(inviteId, bindingId, command.decision, check);
          break;
        case 'replace':
          if (!target) fail('authority/unavailable');
          await target.replace(bindingId, expectedRev, scope, check);
          break;
      }
      if (action !== 'status') this.revision++;
      const result = await this.status(svg);
      check();
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async stop() {
    this.closed = true;
    await this.disable(false);
    await this.queue;
  }
}
