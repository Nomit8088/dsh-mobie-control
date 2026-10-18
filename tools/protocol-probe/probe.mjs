#!/usr/bin/env node
/**
 * DSH mobile protocol probe — phase 0.
 *
 * Verifies, against a real `dsh --profile web` instance:
 *   1. v1 cookie exchange: GET <printed url with ?token=...> without following the 303
 *   2. unary RPC: POST /api/session/list  (envelope {type, rpcId, method, payload:{args}})
 *   3. WebSocket mux: /api/remote.mux, open $events and wait for the `ready` frame
 *   4. session/follow stream: snapshot (cursor/records) + live event/assistant-stream frames
 *   5. session/control stream: baseline frame
 *
 * Usage:
 *   node probe.mjs "http://127.0.0.1:3080/?token=<launch-token>"
 *   DSH_TOKEN_URL="http://..." node probe.mjs
 *
 * Exit code 0 means every step above produced a valid response.
 */
import WebSocket from 'ws';

const TOKEN_URL = process.argv[2] ?? process.env.DSH_TOKEN_URL;
if (!TOKEN_URL) {
  console.error('usage: node probe.mjs "http://127.0.0.1:<port>/?token=<launch-token>"');
  process.exit(2);
}

const log = (...args) => console.log('[probe]', ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout after ${ms}ms: ${label}`)), ms)),
  ]);

function cookieHeaderFrom(response) {
  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
  return setCookies.map((raw) => raw.split(';', 1)[0]).join('; ');
}

async function main() {
  const tokenUrl = new URL(TOKEN_URL);
  const httpBase = tokenUrl.origin;
  const wsBase = httpBase.replace(/^http/, 'ws');

  // ── 1. launch token → v1 cookie (do NOT follow the 303 redirect) ────────────
  const exchange = await fetch(tokenUrl, { redirect: 'manual' });
  const cookie = cookieHeaderFrom(exchange);
  if (!cookie) {
    throw new Error(`token exchange produced no Set-Cookie (status ${exchange.status}); wrong/expired token?`);
  }
  log('token exchange:', exchange.status, '| authority:', tokenUrl.host, '| cookie:', `${cookie.slice(0, 30)}…`);

  // ── 2. unary RPC over POST /api/<ns>/<method> ───────────────────────────────
  let rpcSeq = 0;
  async function rpc(method, args = {}) {
    const rpcId = `probe-${++rpcSeq}`;
    const body = { type: 'client-request', rpcId, method, payload: { args } };
    const response = await fetch(`${httpBase}/api/${method}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`RPC ${method} HTTP ${response.status}: ${text.slice(0, 240)}`);
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      throw new Error(`RPC ${method} returned non-JSON: ${text.slice(0, 240)}`);
    }
    if (message.type !== 'server-response' || message.rpcId !== rpcId) {
      throw new Error(`RPC ${method} envelope mismatch: ${JSON.stringify(message).slice(0, 240)}`);
    }
    if (!message.result?.ok) {
      throw new Error(`RPC ${method} failed: ${JSON.stringify(message.result?.error ?? message.result)}`);
    }
    return message.result.value;
  }

  const listValue = await rpc('session/list', { _request: {} });
  const sessions = listValue?.items ?? [];
  log(`session/list ok: ${sessions.length} sessions`);
  const sessionPreview = [...sessions]
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, 5)
    .map((s) => ({ sessionId: s.sessionId, running: s.running, blank: s.blank, cwd: s.cwd ?? null }));
  console.log(JSON.stringify({ sessions: sessionPreview }, null, 2));

  // ── 3. WebSocket mux + $events ready ────────────────────────────────────────
  const ws = new WebSocket(`${wsBase}/api/remote.mux`, { headers: { cookie } });
  /** @type {Map<string, { resolve: (v:any)=>void, reject: (e:Error)=>void, items: any[], settled: boolean, resolveOn: (v:any)=>boolean }>} */
  const streams = new Map();
  let streamSeq = 0;

  function openStream(endpoint, payload, resolveOn) {
    const streamId = `s${++streamSeq}`;
    return new Promise((resolve, reject) => {
      streams.set(streamId, { resolve, reject, items: [], settled: false, resolveOn });
      ws.send(JSON.stringify({ type: 'open', streamId, endpoint, payload }));
    });
  }

  ws.on('message', (raw) => {
    let frame;
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const stream = streams.get(frame.streamId);
    if (!stream) return;
    if (frame.type === 'item') {
      stream.items.push(frame.value);
      if (!stream.settled && stream.resolveOn(frame.value)) {
        stream.settled = true;
        stream.resolve(frame.value);
      }
    } else if (frame.type === 'error') {
      stream.reject(new Error(`stream ${frame.streamId} (${frame.endpoint ?? '?'}) error: ${JSON.stringify(frame.error)}`));
    } else if (frame.type === 'end' && !stream.settled) {
      stream.resolve(null);
    }
  });
  ws.on('close', () => {
    for (const stream of streams.values()) {
      if (!stream.settled) stream.reject(new Error('WebSocket closed before stream settled'));
    }
  });
  ws.on('error', (error) => log('WS error:', error?.message ?? error));

  await withTimeout(
    new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    }),
    5000,
    'WebSocket open',
  );
  log('WS connected:', `${wsBase}/api/remote.mux`);

  const ready = await withTimeout(
    openStream('$events', { args: {} }, (value) => value?.type === 'ready'),
    5000,
    '$events ready',
  );
  log('$events ready frame:', JSON.stringify({ clientId: ready?.clientId, host: ready?.host }));

  // ── 4. session/follow: snapshot + live frames ───────────────────────────────
  const target = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  if (!target) {
    log('no sessions on this host; skipping session/follow');
  } else {
    const followStreamId = `s${streamSeq + 1}`;
    const followPromise = openStream(
      'session/follow',
      {
        args: {
          request: {
            address: { kind: 'session', sessionId: target.sessionId },
            assistantStream: true,
          },
        },
      },
      (value) => value?.type === 'snapshot',
    );
    const snapshot = await withTimeout(followPromise, 8000, 'session/follow snapshot');
    const records = Array.isArray(snapshot?.records) ? snapshot.records : [];
    log(
      `session/follow snapshot: cursor=${snapshot?.cursor} records=${records.length} hasMore=${snapshot?.hasMore} projections=${Object.keys(snapshot?.projections ?? {}).length}`,
    );
    console.log(
      JSON.stringify(
        {
          follow: {
            sessionId: target.sessionId,
            cursor: snapshot?.cursor ?? null,
            records: records.length,
            header: snapshot?.header
              ? { id: snapshot.header.id, version: snapshot.header.version, createdAt: snapshot.header.createdAt }
              : null,
          },
        },
        null,
        2,
      ),
    );

    await sleep(1200);
    const followStream = streams.get(followStreamId);
    const frameTypes = new Map();
    for (const item of followStream?.items ?? []) {
      const type = item?.type === 'event' ? `event:${item.event?.type ?? '?'}` : (item?.type ?? '?');
      frameTypes.set(type, (frameTypes.get(type) ?? 0) + 1);
    }
    log('follow stream frames:', [...frameTypes.entries()].map(([k, v]) => `${k}×${v}`).join(', ') || '(none)');
  }

  // ── 5. session/control: baseline frame ─────────────────────────────────────
  const control = await withTimeout(
    openStream('session/control', { args: {} }, (value) => value?.type === 'baseline'),
    5000,
    'session/control baseline',
  );
  log('session/control baseline:', JSON.stringify({ sessions: Object.keys(control?.value?.projections ?? {}).length }));

  ws.close();
  log('probe OK');
}

main().catch((error) => {
  console.error('[probe] FAILED:', error?.stack ?? error);
  process.exitCode = 1;
});
