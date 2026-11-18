#!/usr/bin/env node
/**
 * Phase A platform HTTPS policy experiment, NOT an App transport implementation.
 * Run from repository root: node --test tools/tls-lab/phase-a-platform.test.mjs
 * No files/keys written, no external DNS/network, no product imports or credentials.
 */
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import test from 'node:test';
import { generate } from 'selfsigned';

const HOST = 'platform.phase-a.invalid';
const OTHER_HOST = 'other.phase-a.invalid';
const LAB_AUTH = 'Bearer phase-a-fake-access';
const LAB_COOKIE = 'phase_a=FAKE_NOT_A_SESSION';
const LAB_BODY = JSON.stringify({ refreshToken: 'phase-a-fake-refresh' });
const BASE_OPTIONS = { keyType: 'ec', curve: 'P-256', algorithm: 'sha256' };

function policyError(code) {
  return Object.assign(new Error(code), { code });
}

async function certificate(cn, ca, { expired = false, isCa = false } = {}) {
  const now = Date.now();
  return generate([{ name: 'commonName', value: cn }], {
    ...BASE_OPTIONS,
    notBeforeDate: new Date(now - 2 * 86400000),
    notAfterDate: new Date(now + (expired ? -86400000 : 86400000)),
    ...(ca ? { ca: { key: ca.private, cert: ca.cert } } : {}),
    extensions: isCa ? [
      { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
      { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    ] : [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: cn }] },
    ],
  });
}

async function peer(cert, handler) {
  const requests = [];
  const snis = [];
  let connections = 0;
  const server = https.createServer({ key: cert.private, cert: cert.cert, minVersion: 'TLSv1.2' }, (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body });
      handler(req, res);
    });
  });
  server.on('secureConnection', socket => { snis.push(socket.servername); });
  server.on('connection', () => { connections += 1; });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server, requests, snis,
    get connections() { return connections; },
    origin: `https://${HOST}:${server.address().port}`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

// Lab-only routing: these reserved names can only become 127.0.0.1.
// Keep URL hostname intact so Node performs its DEFAULT hostname verification/SNI.
function loopbackLookup(hostname, options, callback) {
  if (![HOST, OTHER_HOST].includes(hostname)) return callback(policyError('LAB_DNS_FORBIDDEN'));
  callback(null, ...(options.all ? [[{ address: '127.0.0.1', family: 4 }]] : ['127.0.0.1', 4]));
}

function labRequest(input, { origin, ca, credentials = true }) {
  const url = new URL(input);
  // Check all destination boundaries BEFORE assembling credential headers/body.
  if (url.protocol !== 'https:') throw policyError('LAB_SCHEME_FORBIDDEN');
  if (url.username || url.password || url.hash) throw policyError('LAB_URL_FORBIDDEN');
  if (url.origin !== origin) throw policyError('LAB_ORIGIN_FORBIDDEN');
  if (!url.pathname.startsWith('/api/v1/') || /%2f|%5c|%2e/i.test(url.pathname)) {
    throw policyError('LAB_PATH_FORBIDDEN');
  }
  const body = credentials ? LAB_BODY : '';
  const headers = credentials ? {
    Authorization: LAB_AUTH, Cookie: LAB_COOKIE, 'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  } : {};
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: credentials ? 'POST' : 'GET', headers,
      ca, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      lookup: loopbackLookup, agent: false,
      // No custom checkServerIdentity, pin, proxy or TLS bypass.
    }, res => {
      res.resume();
      res.once('error', reject);
      res.once('end', () => {
        // https.request does not follow; deliberately reject every 3xx, including same origin.
        if (res.statusCode >= 300 && res.statusCode <= 399) return reject(policyError('LAB_REDIRECT_FORBIDDEN'));
        resolve({ status: res.statusCode });
      });
    });
    req.setTimeout(3000, () => req.destroy(policyError('LAB_TIMEOUT')));
    req.once('error', reject);
    req.end(body);
  });
}

async function rejectsCode(action, code) {
  await assert.rejects(async () => action(), error => error.code === code);
}

test('Phase A: independent loopback CA/hostname/origin policy (not Android evidence)', { timeout: 30000 }, async t => {
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0', 'remove TLS-disabling environment before running');
  const [ca, rogueCa] = await Promise.all([
    certificate('phase-a-lab-ca', null, { isCa: true }),
    certificate('phase-a-untrusted-ca', null, { isCa: true }),
  ]);
  const [good, wrongHost, expired, badChain] = await Promise.all([
    certificate(HOST, ca), certificate(OTHER_HOST, ca),
    certificate(HOST, ca, { expired: true }), certificate(HOST, rogueCa),
  ]);
  const root = new X509Certificate(ca.cert);
  assert.equal(root.ca, true);
  for (const leaf of [good, wrongHost, expired]) {
    const x509 = new X509Certificate(leaf.cert);
    assert.equal(x509.ca, false);
    assert.equal(x509.verify(root.publicKey), true);
  }
  const peers = [];
  t.after(async () => { await Promise.all(peers.map(p => p.close())); });
  async function addPeer(cert, handler = (_req, res) => res.end('lab-ok')) {
    const p = await peer(cert, handler);
    peers.push(p);
    return p;
  }
  const sink = await addPeer(good);
  const platform = await addPeer(good, (req, res) => {
    const url = new URL(req.url, 'https://lab.invalid');
    if (url.pathname.startsWith('/api/v1/redirect/')) {
      const code = Number(url.pathname.split('/').at(-1));
      const target = url.searchParams.get('target') ?? 'port';
      const locations = {
        port: `${sink.origin}/api/v1/capture`,
        host: `${platform.origin.replace(HOST, OTHER_HOST)}/api/v1/capture`,
        downgrade: `http://${HOST}:${sink.server.address().port}/api/v1/capture`,
        same: `${platform.origin}/api/v1/capture`,
      };
      res.writeHead(code, { Location: locations[target] });
    }
    res.end('lab-ok');
  });
  const options = { origin: platform.origin, ca: ca.cert };
  const request = path => labRequest(`${platform.origin}${path}`, options);

  await t.test('positive control: trusted CA + matching SAN + original DNS SNI', async () => {
    assert.deepEqual(await request('/api/v1/control'), { status: 200 });
    assert.deepEqual(platform.snis, [HOST]);
    assert.equal(platform.requests[0].headers.host, new URL(platform.origin).host);
    assert.equal(platform.requests[0].headers.authorization, LAB_AUTH);
    assert.equal(platform.requests[0].headers.cookie, LAB_COOKIE);
    assert.equal(platform.requests[0].body, LAB_BODY);
  });

  for (const [label, cert, expected] of [
    ['untrusted CA', badChain, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
    ['expired trusted leaf', expired, 'CERT_HAS_EXPIRED'],
    ['wrong SAN signed by trusted CA', wrongHost, 'ERR_TLS_CERT_ALTNAME_INVALID'],
  ]) {
    await t.test(`${label}: no HTTP credentials reach server`, async () => {
      const p = await addPeer(cert);
      await rejectsCode(() => labRequest(`${p.origin}/api/v1/control`, { origin: p.origin, ca: ca.cert }), expected);
      assert.equal(p.connections, 1, 'TLS negative case actually attempted a connection');
      assert.equal(p.requests.length, 0, 'handshake fails before HTTP headers/body');
      t.diagnostic(`observed ${expected}; HTTP requests=0`);
    });
  }

  await t.test('sink positive control is reachable without credentials', async () => {
    assert.equal((await labRequest(`${sink.origin}/api/v1/control`, { origin: sink.origin, ca: ca.cert, credentials: false })).status, 200);
    assert.equal(sink.requests[0].headers.authorization, undefined);
    assert.equal(sink.requests[0].headers.cookie, undefined);
    assert.equal(sink.requests[0].body, '');
  });
  const sinkBaseline = sink.connections;
  const controlRequests = platform.requests.length;
  await t.test('origin/protocol/userinfo/path/fragment guard rejects before I/O', async () => {
    for (const [url, code] of [
      [`${sink.origin}/api/v1/capture`, 'LAB_ORIGIN_FORBIDDEN'],
      [`${platform.origin.replace(HOST, OTHER_HOST)}/api/v1/capture`, 'LAB_ORIGIN_FORBIDDEN'],
      [`${platform.origin.replace('https:', 'http:')}/api/v1/capture`, 'LAB_SCHEME_FORBIDDEN'],
      [`${platform.origin.replace('https://', 'https://fake:fake@')}/api/v1/capture`, 'LAB_URL_FORBIDDEN'],
      [`${platform.origin}/api/v1/control#fragment`, 'LAB_URL_FORBIDDEN'],
      [`${platform.origin}/mobile/v2/pair/claim`, 'LAB_PATH_FORBIDDEN'],
      [`${platform.origin}/api/v1/../../mobile/v2`, 'LAB_PATH_FORBIDDEN'],
      [`${platform.origin}/api/v1/%2fmobile`, 'LAB_PATH_FORBIDDEN'],
    ]) await rejectsCode(() => labRequest(url, options), code);
    assert.equal(platform.requests.length, controlRequests);
    assert.equal(sink.connections, sinkBaseline);
  });

  for (const [status, target] of [
    [301, 'port'], [302, 'port'], [303, 'port'], [307, 'port'], [308, 'port'],
    [302, 'host'], [307, 'downgrade'], [308, 'same'],
  ]) {
    await t.test(`HTTP ${status} redirect (${target}): reject without replaying credentials`, async () => {
      const before = platform.requests.length;
      await rejectsCode(() => request(`/api/v1/redirect/${status}?target=${target}`), 'LAB_REDIRECT_FORBIDDEN');
      assert.equal(platform.requests.length, before + 1, 'only original allowed-origin request');
      assert.equal(platform.requests.at(-1).headers.authorization, LAB_AUTH);
      assert.equal(platform.requests.at(-1).headers.cookie, LAB_COOKIE);
      assert.equal(platform.requests.at(-1).body, LAB_BODY);
      assert.equal(sink.connections, sinkBaseline, 'redirect sink received no additional TCP connection');
      assert.equal(sink.requests.length, 1, 'sink only saw its credential-free positive control');
      assert.equal(platform.requests.filter(r => r.url === '/api/v1/capture').length, 0);
    });
  }
  t.diagnostic(`runtime=${process.version} ${process.platform}/${process.arch}; OpenSSL=${process.versions.openssl}; generated CA/keys memory-only; sink HTTP requests=1 (credential-free control only)`);
});
