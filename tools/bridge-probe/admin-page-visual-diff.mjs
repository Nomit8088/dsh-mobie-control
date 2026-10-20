#!/usr/bin/env node
/**
 * Visual before/after comparison for the pairing page refactor (task-1).
 *
 * The P1/P2 pairing page is the only working admin UI today, so the refactor
 * that extracted the shared CSS must not change its rendering. This script loads
 * the pre-refactor HTML and the current renderPairingHtml() output in the same
 * headless browser at the same viewport and writes both screenshots plus the
 * console-error counts. The screenshots are compared by a human (read_image);
 * the script only automates capture + "does the page still run".
 *
 *   node tools/bridge-probe/admin-page-visual-diff.mjs --before <file> [--out <dir>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const beforeIndex = argv.indexOf('--before');
const outIndex = argv.indexOf('--out');
const OUT_DIR = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : path.join(ROOT, '.tmp', 'admin-page-visual-diff');
const BEFORE_PATH = beforeIndex >= 0 ? path.resolve(argv[beforeIndex + 1]) : path.join(OUT_DIR, 'pairing-before.html');
mkdirSync(OUT_DIR, { recursive: true });
if (!existsSync(BEFORE_PATH)) {
  console.error('missing --before file: ' + BEFORE_PATH);
  process.exit(2);
}

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const browserPath = BROWSERS.find((candidate) => existsSync(candidate));
if (browserPath === undefined) {
  console.error('no Chromium-family browser found');
  process.exit(2);
}

const { renderPairingHtml } = await import('../../packages/dsh-mobile-bridge/src/admin-html.ts');
const AFTER_PATH = path.join(OUT_DIR, 'pairing-after.html');
writeFileSync(
  AFTER_PATH,
  renderPairingHtml({
    code: '482913',
    expiresAt: Date.now() + 60_000,
    pairingUri: 'dshmobile://pair?v=1&u=wss%3A%2F%2F192.168.1.5%3A3780%2Fmobile%2Fv1&h=h_render_0123456789',
    wsUrl: 'wss://192.168.1.5:3780/mobile/v1',
    hostName: 'RENDER-HOST',
    hostId: 'h_render_0123456789',
    tlsFp: 'AA:BB:CC:DD:EE:FF',
    lanAddresses: ['192.168.1.5'],
    currentIp: '192.168.1.5',
    adminToken: 'T'.repeat(43),
  }),
  'utf8',
);

const bodies = new Map([
  ['/before.html', readFileSync(BEFORE_PATH, 'utf8')],
  ['/after.html', readFileSync(AFTER_PATH, 'utf8')],
]);
const server = createServer((request, response) => {
  const body = bodies.get(request.url.split('?')[0]);
  if (body === undefined) { response.writeHead(404); response.end('nope'); return; }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const profile = path.join(OUT_DIR, 'profile');
const child = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + profile, '--remote-debugging-port=0', '--window-size=600,1200', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

const wsUrl = await new Promise((resolve, reject) => {
  let buffer = '';
  const timer = setTimeout(() => reject(new Error('browser did not expose CDP')), 30000);
  child.stderr.on('data', (chunk) => {
    buffer += chunk.toString();
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
    if (match) { clearTimeout(timer); resolve(match[1]); }
  });
  child.once('exit', (code) => { clearTimeout(timer); reject(new Error('browser exited code=' + code)); });
});
const devtoolsPort = new URL(wsUrl).port;

async function shoot(file, name) {
  const target = await (await fetch('http://127.0.0.1:' + devtoolsPort + '/json/new?' + encodeURIComponent('http://127.0.0.1:' + port + '/' + file), { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const errors = [];
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push('console.error: ' + message.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params) => new Promise((resolve) => {
    const messageId = ++id;
    pending.set(messageId, resolve);
    socket.send(JSON.stringify({ id: messageId, method, params: params || {} }));
  });
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 600, height: 1100, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' + file });
  await new Promise((resolve) => setTimeout(resolve, 1800));
  // Freeze the countdown so the two screenshots are comparable.
  await send('Runtime.evaluate', { expression: 'document.getElementById("timer-text").textContent = "有效时间剩余: 60秒"; document.getElementById("timer-bar").style.width = "100%";' });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const pngPath = path.join(OUT_DIR, name + '.png');
  writeFileSync(pngPath, Buffer.from(shot.result.data, 'base64'));
  socket.close();
  return { pngPath, errors };
}

const before = await shoot('before.html', 'before');
const after = await shoot('after.html', 'after');
child.kill();
await new Promise((resolve) => setTimeout(resolve, 300));
server.close();

console.log('before: ' + before.pngPath + ' consoleErrors=' + before.errors.length + ' ' + JSON.stringify(before.errors).slice(0, 300));
console.log('after : ' + after.pngPath + ' consoleErrors=' + after.errors.length + ' ' + JSON.stringify(after.errors).slice(0, 300));
console.log('compare the two PNGs side by side (read_image); expected difference: one nav button in the card header.');
