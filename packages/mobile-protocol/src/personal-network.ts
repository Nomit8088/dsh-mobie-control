/** Node-only LAN endpoint. The embedding product supplies its own TLS generator and ws installation. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { WebSocketServer } from 'ws';
import { DEFAULT_LIMITS, MAX_CONNECTIONS_PER_HOST, MAX_INBOUND_FRAME_BYTES, OUTBOUND_BUFFER_MAX_BYTES } from './constants.ts';
import { isPersonalId, isPersonalKey, isPersonalLanHost, PERSONAL_PATH,
  type PersonalIdentity, type PersonalKind } from './personal-access.ts';
import { platformExact } from './platform.ts';
import { PersonalStore } from './personal-store.ts';
import { isPersonalVpnHost, type PersonalRoute } from './personal-routes.ts';
import type { PersonalTargetServer } from './personal-target.ts';

type Tls = { certPem: string; keyPem: string };
interface Stored { schema: 1; identity: PersonalIdentity; ownerRef: string; privateKey: string; tls: Tls }
export interface PersonalKeys {
  identity: PersonalIdentity; ownerRef: string; tls: Tls; store: PersonalStore; sign(text: string): string;
}
const privateFile = (path: string, dir = false) => {
  const stat = lstatSync(path);
  if (realpathSync.native(path) !== resolve(path) || !(dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && stat.size < 65536)
    || (process.platform !== 'win32' && (stat.uid !== process.geteuid!() || (stat.mode & 0o077) !== 0))) throw new Error('storage/unavailable');
};
const pin = (cert: X509Certificate) => createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64url');

export function writePersonalFile(file: string, value: string) {
  const dir = dirname(file);
  privateFile(dir, true);
  const temp = `${file}.${randomBytes(12).toString('hex')}`;
  const fd = openSync(temp, 'wx', 0o600);
  try { writeFileSync(fd, value); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
  if (process.platform !== 'win32') {
    const directory = openSync(dir, 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}
const id = () => randomBytes(16).toString('base64url');

function readKeys(dir: string, kind: PersonalKind) {
  try {
    const file = join(dir, 'identity.json');
    privateFile(dir, true);
    privateFile(file);
    const raw = readFileSync(file, 'utf8');
    const saved: Stored = JSON.parse(raw);
    const string = (v: unknown) => typeof v === 'string' && v.length > 0;
    if (JSON.stringify(saved) !== raw || !platformExact(saved, { schema: v => v === 1, ownerRef: isPersonalId,
      identity: v => platformExact(v, { kind: k => k === kind, targetId: isPersonalId, signKey: isPersonalKey, pin: isPersonalKey }),
      privateKey: string, tls: v => platformExact(v, { certPem: string, keyPem: string }) })) throw new Error();
    const { identity, ownerRef, tls } = saved;
    const key = createPrivateKey(saved.privateKey);
    const cert = new X509Certificate(tls.certPem);
    if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ format: 'jwk' }).x !== identity.signKey
      || !cert.checkPrivateKey(createPrivateKey(tls.keyPem)) || pin(cert) !== identity.pin) throw new Error();
    return { identity, ownerRef, tls, key };
  } catch { throw Object.assign(new Error('storage/unavailable'), { code: 'storage/unavailable' }); }
}

/** Verify existing material without minting keys, returning credentials or opening the recovery path. */
export function inspectPersonalIdentity(dir: string, kind: PersonalKind) {
  const { identity, ownerRef } = readKeys(dir, kind);
  return { identity, ownerRef };
}

/** Directory creation is the only enrollment point. A partial or damaged installation never generates replacement keys. */
export async function personalKeys(dir: string, kind: PersonalKind, generate: () => Promise<Tls>): Promise<PersonalKeys> {
  try {
    const file = join(dir, 'identity.json');
    const create = !lstatSync(dir, { throwIfNoEntry: false });
    if (create) {
      const { certPem, keyPem } = await generate();
      const pair = generateKeyPairSync('ed25519');
      const record: Stored = { schema: 1, identity: { kind, targetId: id(), signKey: pair.publicKey.export({ format: 'jwk' }).x!,
        pin: pin(new X509Certificate(certPem)) }, ownerRef: id(), tls: { certPem, keyPem },
        privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
      mkdirSync(dir, { mode: 0o700 });
      privateFile(dir, true);
      const fd = openSync(file, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd); } finally { closeSync(fd); }
    }
    const { identity, ownerRef, tls, key } = readKeys(dir, kind);
    const store = new PersonalStore(dir, identity, create);
    return { identity, ownerRef, tls, store, sign: text => sign(null, Buffer.from(text), key).toString('base64url') };
  } catch { throw Object.assign(new Error('storage/unavailable'), { code: 'storage/unavailable' }); }
}

export function personalInterfaces(kind: PersonalRoute['kind'] = 'lan') {
  const allowed = kind === 'systemVpn' ? isPersonalVpnHost : isPersonalLanHost;
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) => (entries ?? []).flatMap(entry => {
    if (entry.internal || entry.family !== 'IPv4' || !entry.cidr || !allowed(entry.address)) return [];
    const fingerprint = createHash('sha256').update(JSON.stringify([name, entry.cidr, entry.mac])).digest('base64url');
    return [{ host: entry.address, fingerprint }];
  }));
}

type ListenerOptions = {
  keys: PersonalKeys; target: PersonalTargetServer; host: string; port: number; WebSocketServer: typeof WebSocketServer;
  kind?: PersonalRoute['kind']; lost?: () => void;
};
export interface PersonalListener { host: string; port: number; endpoint: string; fingerprint: string; close(): Promise<void> }

export async function listenPersonal(options: ListenerOptions): Promise<PersonalListener> {
  const { keys, target, host, port, kind = 'lan' } = options;
  if (kind !== 'lan' && kind !== 'systemVpn') throw new Error('permission/denied');
  const allowed = kind === 'systemVpn' ? isPersonalVpnHost : isPersonalLanHost;
  const selected = personalInterfaces(kind).filter(row => row.host === host);
  if (selected.length !== 1 || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('permission/denied');
  const { fingerprint } = selected[0];
  const cert = new X509Certificate(keys.tls.certPem);
  const valid = () => {
    try {
      const rows = personalInterfaces(kind).filter(row => row.host === host);
      return Date.now() >= Date.parse(cert.validFrom) && Date.now() < Date.parse(cert.validTo)
        && rows.length === 1 && rows[0].fingerprint === fingerprint;
    } catch { return false; }
  };
  if (!valid()) throw new Error('authority/unavailable');
  const server = createServer({ key: keys.tls.keyPem, cert: keys.tls.certPem, minVersion: 'TLSv1.2',
    handshakeTimeout: 8_000, headersTimeout: 8_000, requestTimeout: 10_000, maxHeaderSize: 8192 }, (_, response) => {
    response.writeHead(404, { connection: 'close' }).end();
  });
  server.maxConnections = MAX_CONNECTIONS_PER_HOST * 2;
  const wss = new options.WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_FRAME_BYTES, perMessageDeflate: false });
  const sockets = new Set<Duplex>();
  const retire = new Set<() => void>();
  const rates = new Map<string, { count: number; reset: number }>();
  let stopped = false;
  let monitor: ReturnType<typeof setInterval> | undefined;
  let bound = 0;
  const close = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(monitor);
    for (const detach of retire) detach();
    for (const client of wss.clients) client.terminate();
    for (const socket of sockets) socket.destroy();
    wss.close();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  const lost = () => {
    if (stopped) return;
    void close();
    options.lost?.();
  };
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const source = req.socket.remoteAddress ?? '';
    const pair = req.url === PERSONAL_PATH.pair;
    const deny = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (stopped || (pair && kind !== 'lan') || req.method !== 'GET' || !allowed(source) || req.socket.localAddress !== host
      || (!pair && req.url !== PERSONAL_PATH[keys.identity.kind])
      || (req.headers.host !== `${host}:${bound}` && !(bound === 443 && req.headers.host === host))
      || Object.keys(req.headers).some(h => ['origin', 'forwarded', 'authorization', 'cookie', 'sec-websocket-protocol'].includes(h)
        || h.startsWith('x-forwarded-'))) { deny('404 Not Found'); return; }
    if (!valid()) { lost(); return; }
    const now = performance.now();
    for (const [ip, row] of rates) if (row.reset <= now) rates.delete(ip);
    const rate = rates.get(source) ?? { count: 0, reset: now + 15_000 };
    if (wss.clients.size >= MAX_CONNECTIONS_PER_HOST || ++rate.count > 20 || (!rates.has(source) && rates.size >= 256)) {
      deny('429 Too Many Requests'); return;
    }
    rates.set(source, rate);
    wss.handleUpgrade(req, socket, head, ws => {
      let authorized = false;
      const timeout = setTimeout(() => ws.terminate(), 10_000);
      const stop = (code: number) => {
        if (ws.readyState === ws.OPEN) ws.close(code);
      };
      ws.on('error', () => ws.terminate());
      try {
        const channel = target.attach(pair ? 'pair' : 'connect', {
          send(value) {
            if (stopped || ws.readyState !== ws.OPEN) throw new Error('closed');
            const frame = JSON.stringify(value);
            const size = Buffer.byteLength(frame);
            if (size > DEFAULT_LIMITS.maxFrameBytes || size + ws.bufferedAmount > OUTBOUND_BUFFER_MAX_BYTES) {
              ws.terminate(); throw new Error('backpressure');
            }
            ws.send(frame);
            const t = (value as { t?: string }).t;
            if (t === 'connect/accepted' || t === 'pair/challenge') {
              clearTimeout(timeout);
              if (t === 'connect/accepted') authorized = true;
              // The target owns the monotonic pair deadline, including local owner confirmation.
            }
          }, close: stop,
        });
        let alive = true;
        const heartbeat = setInterval(() => {
          if (ws.readyState !== ws.OPEN || !alive) { ws.terminate(); return; }
          alive = false;
          ws.ping();
        }, DEFAULT_LIMITS.pingIntervalMs);
        ws.on('pong', () => { alive = true; });
        const detach = () => {
          if (!retire.delete(detach)) return;
          clearInterval(heartbeat);
          clearTimeout(timeout);
          channel.detach();
        };
        retire.add(detach);
        ws.once('close', detach);
        ws.on('message', (data, binary) => {
          try {
            if (stopped || !retire.has(detach)) return;
            if (binary || !Buffer.isBuffer(data) || (!authorized && data.length > 16384)) throw new Error();
            const text = data.toString('utf8');
            const value = JSON.parse(text);
            if (JSON.stringify(value) !== text) throw new Error();
            void channel.receive(value).catch(() => ws.terminate());
          } catch { detach(); stop(4002); }
        });
      } catch { clearTimeout(timeout); ws.terminate(); }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host, port, exclusive: true }, () => { server.off('error', reject); resolve(); });
    });
    server.on('error', lost);
    bound = (server.address() as AddressInfo).port;
    monitor = setInterval(() => { try { if (!valid()) lost(); } catch { lost(); } }, 2000);
    monitor.unref();
    const path = kind === 'lan' ? PERSONAL_PATH.pair : PERSONAL_PATH[keys.identity.kind];
    return { host, port: bound, fingerprint, endpoint: `wss://${host}:${bound}${path}`, close };
  } catch (cause) { await close(); throw cause; }
}
