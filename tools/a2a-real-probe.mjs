#!/usr/bin/env node
/**
 * Read-only P7 preflight for a real Gateway, Bridge and Bot deployment.
 * It deliberately does not mint leases, read private keys or create DSH sessions.
 */
const checks = [
  ['gateway-trust', process.env.A2A_GATEWAY_ORIGIN ?? 'https://www.timonstack.cloud', '/healthz/trust'],
  ['gateway-keys', process.env.A2A_GATEWAY_ORIGIN ?? 'https://www.timonstack.cloud', '/api/v1/trust/keys'],
  ['bot-metadata', process.env.A2A_BOT_ORIGIN ?? 'https://bot.timonstack.cloud', '/oauth/mcp/client-metadata.json'],
  ['bot-local-health', process.env.A2A_BOT_LOCAL ?? 'http://127.0.0.1:8788', '/healthz'],
];
let failed = false;
for (const [name, origin, path] of checks) {
  const url = `${origin.replace(/\/$/u, '')}${path}`;
  try {
    const response = await fetch(url, { redirect: 'error' });
    const body = await response.text();
    const parsed = (() => { try { return JSON.parse(body); } catch { return undefined; } })();
    const ok = response.ok && (name !== 'gateway-trust' || parsed?.status === 'green');
    if (!ok) failed = true;
    console.log(JSON.stringify({ name, url, status: response.status, ok, ...(parsed === undefined ? {} : { body: parsed }) }));
  } catch (error) {
    failed = true;
    console.log(JSON.stringify({ name, url, ok: false, error: error instanceof Error ? error.message : String(error) }));
  }
}
if (process.env.A2A_BOT_WS) {
  const { WebSocket } = await import('ws');
  await new Promise(resolve => {
    const ws = new WebSocket(process.env.A2A_BOT_WS, { rejectUnauthorized: false });
    const timer = setTimeout(() => { failed = true; console.log(JSON.stringify({ name: 'bot-handshake', ok: false, outcome: 'timeout' })); ws.terminate(); resolve(); }, 8_000);
    ws.once('open', () => ws.send('{}'));
    ws.once('message', data => {
      clearTimeout(timer);
      let body; try { body = JSON.parse(String(data)); } catch { body = String(data); }
      const ok = body?.error?.code === 'protocol/bad-frame';
      if (!ok) failed = true;
      console.log(JSON.stringify({ name: 'bot-handshake', ok, body })); ws.close(); resolve();
    });
    ws.once('unexpected-response', (_req, response) => { clearTimeout(timer); failed = true; console.log(JSON.stringify({ name: 'bot-handshake', ok: false, status: response.statusCode })); resolve(); });
    ws.once('error', error => { clearTimeout(timer); failed = true; console.log(JSON.stringify({ name: 'bot-handshake', ok: false, error: error.message })); resolve(); });
  });
}
if (process.env.A2A_GATEWAY_WS) {
  const { WebSocket } = await import('ws');
  await new Promise(resolve => {
    const ws = new WebSocket(process.env.A2A_GATEWAY_WS, { rejectUnauthorized: false });
    const timer = setTimeout(() => { failed = true; console.log(JSON.stringify({ name: 'gateway-bot-path', ok: false, outcome: 'timeout' })); ws.terminate(); resolve(); }, 8_000);
    ws.once('open', () => { clearTimeout(timer); failed = true; console.log(JSON.stringify({ name: 'gateway-bot-path', ok: false, outcome: 'unexpected-open' })); ws.close(); resolve(); });
    ws.once('unexpected-response', (_req, response) => { clearTimeout(timer); const ok = response.statusCode === 404; if (!ok) failed = true; console.log(JSON.stringify({ name: 'gateway-bot-path', ok, status: response.statusCode })); resolve(); });
    ws.once('error', error => { clearTimeout(timer); failed = true; console.log(JSON.stringify({ name: 'gateway-bot-path', ok: false, error: error.message })); resolve(); });
  });
}
process.exitCode = failed ? 1 : 0;
