// Isolated host probes only. The caller owns the disposable Linux network namespace and scratch directory.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { generate } from 'selfsigned';
import { platformCanonicalJson } from '../../packages/mobile-protocol/lib/index.js';
import { PlatformApi } from '../../packages/gateway/src/platform-api.ts';
import { platformId, PlatformHttpError } from '../../packages/gateway/src/platform-common.ts';
import { installControlStream } from '../../packages/gateway/src/platform-control-stream.ts';
import { FixedDomains, wholeDomainConsent } from '../../packages/gateway/src/platform-fixed-domain.ts';
import { header, jsonResponse, safeHeaders } from '../../packages/gateway/src/platform-http-wire.ts';
import { platformServices } from '../../packages/gateway/src/platform-server.ts';
import { PlatformSigning } from '../../packages/gateway/src/platform-signing.ts';
import { PlatformStore } from '../../packages/gateway/src/platform-store.ts';

const hostname = 'gateway.fixture.example.com';
const origin = `https://${hostname}`;
const loopback = '127.0.0.1';

// Connect only to this listener, retaining DNS certificate verification and the Gateway's Host check.
function call(ca, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: loopback, port: 443, servername: hostname, ca, agent: false,
      path, method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Host: hostname, 'Content-Type': 'application/json', ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject);
      res.on('end', () => {
        try {
          const data = JSON.parse(text);
          if (![200, 202].includes(res.statusCode)) throw new Error(`${path} HTTP ${res.statusCode} ${data.error}`);
          resolve({ data, cookie: res.headers['set-cookie']?.[0].split(';')[0] });
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject).end(body === undefined ? undefined : platformCanonicalJson(body));
  });
}

async function login(auth, ca) {
  const username = 'fixture.admin';
  const password = randomBytes(24).toString('base64url');
  const { token } = auth.bootstrap(username, 'Probe owner');
  const csrf = '/api/v1/auth/web-csrf';
  const pre = await call(ca, csrf);
  const headers = { Origin: origin, Cookie: pre.cookie, 'X-CSRF-Token': pre.data.csrf };
  await call(ca, '/api/v1/auth/activate', { token, password }, headers);
  const session = await call(ca, '/api/v1/auth/login', { clientType: 'web', username, password }, headers);
  const Cookie = session.cookie;
  const current = await call(ca, csrf, undefined, { Cookie });
  const admin = async (path, body) => (await call(ca, path, body, { Origin: origin, Cookie, 'X-CSRF-Token': current.data.csrf })).data;
  return { accountId: session.data.account.accountId, admin };
}

export async function startProbeGateway(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(resolve(dir), 'gateway-'));
  const caFile = join(root, 'ca.pem');
  const tls = await generate([{ name: 'commonName', value: hostname }], {
    keySize: 2048, algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 60_000),
    notAfterDate: new Date(Date.now() + 86_400_000),
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: hostname }] }],
  });
  writeFileSync(caFile, tls.cert, { flag: 'wx' });
  const store = new PlatformStore({ origin, initialize: true, dbPath: join(root, 'authority', 'platform.sqlite'),
    witnessPath: join(root, 'witness', 'platform.sqlite') });
  let server, stopStreams, closing;
  function close() {
    return closing ??= (async () => {
      stopStreams?.();
      if (server?.listening) {
        const stopped = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await stopped;
      }
    })().finally(() => store.close());
  }
  try {
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    const signing = new PlatformSigning(store, key);
    signing.initialize();
    const { auth, control, bots } = platformServices(store, undefined, signing);
    const api = new PlatformApi(store, auth, control, signing, undefined, undefined, undefined, bots);
    const domains = new FixedDomains(store.db);
    server = createServer({ cert: tls.cert, key: tls.private }, async (req, res) => {
      safeHeaders(res);
      try {
        if (req.socket.remoteAddress !== loopback || header(req, 'host') !== hostname) throw new PlatformHttpError('permission/denied');
        await api.handle(req, res, req.url);
      } catch (error) {
        if (res.destroyed || res.headersSent) return res.destroy();
        const failure = error instanceof PlatformHttpError ? error : new PlatformHttpError('authority/unavailable');
        jsonResponse(res, failure.status, { error: failure.code });
      }
    });
    stopStreams = installControlStream(server, api, hostname);
    server.listen(443, loopback);
    await once(server, 'listening');
    const { accountId, admin } = await login(auth, tls.cert);

    function snapshot(hostId) {
      const view = control.consoleHosts(accountId, store.trustedNow(), true).find(v => v.host.hostId === hostId);
      if (!view) return { registered: false, approved: false, online: false, contact: 'unobserved' };
      const { host, contact, lastContactAt, policy, sync } = view;
      const { approval, status, mode, desiredRevision, appliedRevision, hostEpoch, bridgeVersion, dshVersion } = host;
      const fixed = domains.reported(hostId), claim = domains.claim(hostId);
      const fixedOwner = mode === 'exclusive' && host.exclusiveOwnerAccountId === accountId
        && claim?.owner_id === accountId && claim.domain_id === fixed?.domain_id;
      return { registered: true, endpointReported: !!fixed?.endpoint, claimed: !!claim, fixedOwner,
        approved: approval === 'approved', approval, status, mode, online: contact === 'online', contact, lastContactAt,
        policy, sync, desiredRevision, appliedRevision, hostEpoch, bridgeVersion, dshVersion };
    }

    async function approve(hostId) {
      assert.match(hostId, /^h_[0-9a-f]{32}$/);
      const until = performance.now() + 60_000;
      async function waitFor(label, ready) {
        let state;
        do {
          state = snapshot(hostId);
          if (ready(state)) return state;
          await delay(150);
        } while (performance.now() < until);
        throw new Error(`Timed out waiting for ${label} ${JSON.stringify(state)}`);
      }
      const registered = await waitFor('host endpoint', state => state.endpointReported && state.online);
      assert.equal(registered.status, 'enabled');
      const submit = body => admin('/api/v1/admin/control-operations', { ...body, operationId: platformId('op_') });
      if (registered.approval === 'pending') {
        const approval = await submit({ type: 'instance.approval.set', payload: { hostId, approved: true },
          expectedRevision: registered.desiredRevision });
        assert.equal(approval.status, 'applied');
      }
      const approved = snapshot(hostId);
      assert(approved.approved && approved.endpointReported);
      if (!approved.claimed) {
        // The claim itself enqueues the initial signed mode.set. Only the real Bridge can ACK it.
        const claim = await submit({ type: 'fixed-owner.claim', hostId, domainId: domains.reported(hostId).domain_id,
          ownerAccountId: accountId, consent: wholeDomainConsent, expectedRevision: approved.desiredRevision });
        assert.equal(claim.type, 'instance.mode.set');
        assert.equal(claim.status, 'pending_sync');
      }
      return waitFor('exclusive mode ACK', state => state.approved && state.status === 'enabled' && state.online
        && state.endpointReported && state.fixedOwner && state.sync === 'synced' && state.policy === 'current');
    }

    return { origin, issuer: store.issuer, caFile, approve, snapshot, close, server, api, control, store, signing, accountId, admin };
  } catch (error) {
    await close();
    throw error;
  }
}
