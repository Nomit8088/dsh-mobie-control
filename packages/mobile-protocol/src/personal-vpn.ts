import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { WebSocketServer } from 'ws';
import { isPersonalKey, isPersonalLanHost, type PersonalIdentity } from './personal-access.ts';
import { isPersonalVpnHost, type PersonalRoute, type PersonalRoutes } from './personal-routes.ts';
import { isPlatformBase64url, platformExact } from './platform.ts';
import type { PersonalErrorCode } from './personal-handshake.ts';
import { listenPersonal, personalInterfaces, writePersonalFile, type PersonalKeys, type PersonalListener } from './personal-network.ts';
import type { PersonalTargetServer } from './personal-target.ts';

type Endpoint = Pick<PersonalListener, 'host' | 'port' | 'fingerprint'>;
interface Saved {
  targetId: string; pin: string; domain: string; routeRev: number; lan: Endpoint; vpn: Endpoint | null;
}
const endpoint = ({ host, port, fingerprint }: Endpoint): Endpoint => ({ host, port, fingerprint });
const same = (a: Endpoint, b: Endpoint) => a.host === b.host && a.port === b.port && a.fingerprint === b.fingerprint;
const positive = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
const valid = (allowed: (host: string) => boolean) => (v: unknown) => platformExact(v, {
  host: h => typeof h === 'string' && allowed(h), port: p => positive(p) && Number(p) <= 65535, fingerprint: isPersonalKey,
});
const evidence = (raw: string) => 'cetus/personal/v1/local-route-state\n' + raw;
function fail(code: PersonalErrorCode): never { throw Object.assign(new Error(code), { code }); }

/** A second, reconnect-only listener. The LAN owner retains the target, credentials and exclusive store lock. */
export class PersonalVpn {
  private readonly file: string;
  private readonly keys: PersonalKeys;
  private readonly target: PersonalTargetServer;
  private readonly lan: Endpoint;
  private readonly domain: string;
  private readonly server: typeof WebSocketServer;
  private listener?: PersonalListener;
  private opening?: Promise<void>;
  private generation = 0;
  private revision = 0;
  private closed = false;

  constructor(dir: string, keys: PersonalKeys, target: PersonalTargetServer, lan: PersonalListener, domain: string, server: typeof WebSocketServer) {
    this.file = join(resolve(dir), 'routes.json');
    this.keys = keys;
    this.target = target;
    this.lan = endpoint(lan);
    this.domain = domain;
    this.server = server;
  }

  /** Read the signed preference without creating a route, listener, store or any replacement material. */
  static inspect(dir: string, identity: PersonalIdentity, revision = 0): Saved | undefined {
    try {
      const file = join(dir, 'routes.json');
      const stat = lstatSync(dir);
      if (realpathSync.native(dir) !== dir || !stat.isDirectory()
        || (process.platform !== 'win32' && (stat.uid !== process.geteuid!() || (stat.mode & 0o077)))) fail('storage/unavailable');
      const read = (file: string) => {
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (!stat) return;
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || realpathSync.native(file) !== file
          || (process.platform !== 'win32' && (stat.uid !== process.geteuid!() || (stat.mode & 0o077)))) fail('storage/unavailable');
        return readFileSync(file, 'utf8');
      };
      const raw = read(file), proof = read(file + '.witness');
      if (!revision && raw === undefined && proof === undefined) return;
      if (!raw || !isPlatformBase64url(proof, 64)) fail('storage/unavailable');
      const { targetId, pin, signKey } = identity;
      const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signKey }, format: 'jwk' });
      if (!verify(null, Buffer.from(evidence(raw)), key, Buffer.from(proof, 'base64url'))) fail('storage/unavailable');
      const state: Saved = JSON.parse(raw);
      if (JSON.stringify(state) !== raw || !platformExact(state, {
        targetId: id => id === targetId, pin: p => p === pin, domain: d => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d),
        routeRev: n => positive(n) && Number(n) >= revision,
        lan: valid(isPersonalLanHost), vpn: v => v === null || valid(isPersonalVpnHost)(v),
      })) fail('storage/unavailable');
      return state;
    } catch { fail('storage/unavailable'); }
  }

  private read(): Saved | undefined {
    const state = PersonalVpn.inspect(dirname(this.file), this.keys.identity, this.revision);
    if (state) this.revision = state.routeRev;
    return state;
  }

  private save(vpn?: Endpoint) {
    const previous = this.read();
    if (previous && previous.domain === this.domain && same(previous.lan, this.lan)
      && (vpn ? previous.vpn && same(previous.vpn, vpn) : !previous.vpn)) return previous;
    const { targetId, pin } = this.keys.identity;
    const state: Saved = { targetId, pin, domain: this.domain, routeRev: this.revision + 1, lan: this.lan,
      vpn: vpn ? endpoint(vpn) : null };
    if (!positive(state.routeRev)) fail('storage/unavailable');
    try {
      const raw = JSON.stringify(state);
      const proof = this.keys.sign(evidence(raw));
      // A torn change or an isolated rollback leaves a mismatched witness and cannot reactivate a listener.
      writePersonalFile(this.file, raw);
      writePersonalFile(this.file + '.witness', proof);
      this.revision = state.routeRev;
      return state;
    } catch { fail('storage/unavailable'); }
  }

  private interfaces() {
    try {
      const rows = personalInterfaces('systemVpn');
      return rows.filter(row => row.host !== this.lan.host && rows.filter(r => r.host === row.host).length === 1);
    } catch { return []; }
  }

  private current() {
    const listener = this.listener;
    if (listener && !this.interfaces().some(row => row.host === listener.host && row.fingerprint === listener.fingerprint)) {
      void this.disable().catch(() => {});
    }
    return this.listener;
  }

  private async bind(host: string, check: () => void, saved?: Saved) {
    check();
    if (this.closed || this.opening || this.listener) fail('operation/conflict');
    if (!saved) this.read();
    const row = this.interfaces().find(item => item.host === host);
    if (!row || (saved && row.fingerprint !== saved.vpn?.fingerprint)) fail('authority/unavailable');
    const generation = ++this.generation;
    const lost = () => {
      if (generation === this.generation) void this.disable().catch(() => {});
    };
    const open = async () => {
      const listener = await listenPersonal({ keys: this.keys, target: this.target, host, port: saved?.vpn?.port ?? 0,
        kind: 'systemVpn', WebSocketServer: this.server, lost }).catch(() => fail('authority/unavailable'));
      try {
        check();
        if (this.closed || generation !== this.generation || listener.fingerprint !== row.fingerprint
          || !this.interfaces().some(r => r.host === host && r.fingerprint === row.fingerprint)) fail('authority/unavailable');
        if (saved) {
          if (!saved.vpn || !same(listener, saved.vpn) || this.read()?.routeRev !== saved.routeRev) fail('authority/unavailable');
        } else this.save(listener);
        this.listener = listener;
      } catch (error) {
        await listener.close();
        throw error;
      }
    };
    this.opening = open();
    try { await this.opening; } finally { this.opening = undefined; }
  }

  async restore(): Promise<void> {
    try {
      const saved = this.read();
      if (saved?.vpn && saved.domain === this.domain && same(saved.lan, this.lan)) {
        await this.bind(saved.vpn.host, () => {}, saved);
      }
    } catch { /* An unavailable or unverified optional route must leave the LAN untouched. */ }
  }

  async enable(host: string, check: () => void): Promise<void> {
    await this.bind(host, check);
  }

  private async retire(persist: boolean) {
    this.generation++;
    const listener = this.listener;
    this.listener = undefined;
    const closing = listener?.close();
    try { if (persist) this.save(); }
    finally { await closing; await this.opening?.catch(() => {}); }
  }

  async disable(): Promise<void> { if (!this.closed) await this.retire(true); }
  async close(): Promise<void> { this.closed = true; await this.retire(false); }

  routes(): PersonalRoutes {
    if (this.closed) fail('authority/unavailable');
    const { targetId, routeRev, lan, vpn } = this.save(this.current());
    const route = (kind: PersonalRoute['kind'], { host, port, fingerprint }: Endpoint): PersonalRoute => {
      const id = createHash('sha256').update(JSON.stringify([targetId, this.domain, kind, host, port, fingerprint])).digest().subarray(0, 16);
      return { routeId: (kind === 'lan' ? 'lan_' : 'vpn_') + id.toString('base64url'), kind, host, port };
    };
    return { targetId, routeRev, routes: [route('lan', lan), ...(vpn ? [route('systemVpn', vpn)] : [])] };
  }

  status(): { vpnAddresses: string[]; vpnHost?: string; vpnPort?: number } {
    const listener = this.current();
    return { vpnAddresses: this.closed ? [] : this.interfaces().map(row => row.host),
      ...(listener ? { vpnHost: listener.host, vpnPort: listener.port } : {}) };
  }
}
