#!/usr/bin/env node
/**
 * Static + real-browser validation of the generated admin pages.
 *
 *   1. extract every <script> body and syntax-check it with new Function()
 *      (catches a broken template literal / escaping mistake in the inlined
 *      QR library or the page logic);
 *   2. load the page in headless Edge/Chrome via CDP and report console errors
 *      plus a screenshot.
 *
 *   node tools/bridge-probe/admin-page-render.mjs [--out <dir>]
 */
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const outIndex = argv.indexOf('--out');
const OUT_DIR = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : path.join(ROOT, '.tmp', 'admin-page-render');
mkdirSync(OUT_DIR, { recursive: true });

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const browserPath = BROWSERS.find((candidate) => existsSync(candidate));

const results = [];
function check(id, ok, detail) {
  results.push({ id, ok: Boolean(ok), detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + id + ' :: ' + detail);
}

const { renderBindingsHtml, renderPairingHtml, renderUnauthorizedHtml } = await import(
  '../../packages/dsh-mobile-bridge/src/admin-html.ts'
);

const TOKEN = 'T'.repeat(43);
const now = Date.now();
const bindingsHtml = renderBindingsHtml({
  hostId: 'h_render_0123456789',
  adminToken: TOKEN,
  items: [
    { bindingId: 'bind_aaaaaaaaaaaaaaaaaaaaaaaa', deviceId: 'dev_1111111111111111111111111111', deviceName: 'Pixel 8 Pro', platform: 'android', role: 'operator', authEpoch: 1, createdAt: now - 86_400_000, certificateExpiresAt: now + 180 * 86_400_000, revokedAt: null },
    { bindingId: 'bind_bbbbbbbbbbbbbbbbbbbbbbbb', deviceId: 'dev_2222222222222222222222222222', deviceName: 'iPad Air', platform: 'ios', role: 'operator', authEpoch: 3, createdAt: now - 7_200_000, certificateExpiresAt: now + 90 * 86_400_000, revokedAt: null },
    { bindingId: 'bind_cccccccccccccccccccccccc', deviceId: 'dev_3333333333333333333333333333', deviceName: null, platform: null, role: 'operator', authEpoch: 2, createdAt: now - 1_800_000, certificateExpiresAt: now + 30 * 86_400_000, revokedAt: now - 1_000_000 },
  ],
});
const pairingHtml = renderPairingHtml({
  code: '482913',
  expiresAt: now + 60_000,
  pairingUri: 'dshmobile://pair?v=1&u=wss%3A%2F%2F192.168.1.5%3A3780%2Fmobile%2Fv1&h=h_render_0123456789',
  wsUrl: 'wss://192.168.1.5:3780/mobile/v1',
  hostName: 'RENDER-HOST',
  hostId: 'h_render_0123456789',
  tlsFp: 'AA:BB:CC:DD:EE:FF',
  lanAddresses: ['192.168.1.5'],
  currentIp: '192.168.1.5',
  adminToken: TOKEN,
});
const emptyHtml = renderBindingsHtml({ hostId: 'h_empty', items: [], adminToken: TOKEN });
const unauthorizedHtml = renderUnauthorizedHtml();

// 1. script syntax -----------------------------------------------------------
function scriptBodies(html) {
  const bodies = [];
  const pattern = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) bodies.push(match[1]);
  return bodies;
}
for (const [name, html] of [['pairing', pairingHtml], ['bindings', bindingsHtml], ['empty', emptyHtml]]) {
  const bodies = scriptBodies(html);
  check('js/' + name + '/script-count', bodies.length > 0, bodies.length + ' inline script blocks');
  let failure;
  for (const [index, body] of bodies.entries()) {
    try {
      // Compile only; nothing executes. A parse error here means the template
      // escaping broke the page.
      new Function(body);
    } catch (error) {
      failure = 'script[' + index + ']: ' + (error && error.message);
      break;
    }
  }
  check('js/' + name + '/syntax', failure === undefined, failure === undefined ? 'all inline scripts parse' : failure);
  // The bootstrap JSON must be parseable and carry the token.
  const stateMatch = /var state = (\{[\s\S]*?\});\n/.exec(html) || /let state = (\{[\s\S]*?\});\n/.exec(html);
  if (stateMatch) {
    let parsed;
    try { parsed = JSON.parse(stateMatch[1]); } catch { parsed = undefined; }
    check('js/' + name + '/state-json', parsed !== undefined && parsed.adminToken === TOKEN, 'bootstrap state JSON parses and carries adminToken');
  }
}

writeFileSync(path.join(OUT_DIR, 'bindings.html'), bindingsHtml, 'utf8');
writeFileSync(path.join(OUT_DIR, 'pairing.html'), pairingHtml, 'utf8');
writeFileSync(path.join(OUT_DIR, 'empty-bindings.html'), emptyHtml, 'utf8');
writeFileSync(path.join(OUT_DIR, 'unauthorized.html'), unauthorizedHtml, 'utf8');

// 2. real browser ------------------------------------------------------------
if (browserPath === undefined) {
  check('browser/available', false, 'no Chromium-family browser found; screenshots skipped');
} else {
  const profile = path.join(OUT_DIR, 'profile');
  rmSync(profile, { recursive: true, force: true });
  const pages = { 'bindings.html': 'bindings', 'pairing.html': 'pairing', 'empty-bindings.html': 'empty-bindings', 'unauthorized.html': 'unauthorized' };
  // Serve over HTTP so relative links and fetch() behave exactly like production.
  const fileBodies = new Map();
  for (const file of Object.keys(pages)) {
    fileBodies.set('/' + file, (await import('node:fs')).readFileSync(path.join(OUT_DIR, file), 'utf8'));
  }
  const server = createServer((request, response) => {
    const body = fileBodies.get(request.url.split('?')[0]);
    if (body === undefined) { response.writeHead(404); response.end('nope'); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const child = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    '--window-size=900,1400',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('browser did not expose a CDP endpoint')), 30000);
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('browser exited code=' + code + ' ' + buffer.slice(-500))); });
  });
  const devtoolsPort = new URL(wsUrl).port;

  async function screenshot(file, name, keepOpen) {
    const target = await (await fetch('http://127.0.0.1:' + devtoolsPort + '/json/new?' + encodeURIComponent('http://127.0.0.1:' + port + '/' + file), { method: 'PUT' })).json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const consoleErrors = [];
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        entry(message);
      }
      if (message.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
      }
    });
    const send = (method, params) => new Promise((resolve) => {
      const messageId = ++id;
      pending.set(messageId, resolve);
      socket.send(JSON.stringify({ id: messageId, method, params: params || {} }));
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' + file });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const evaluate = async (expression) => {
      const outcome = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (outcome.result?.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(outcome.result.exceptionDetails).slice(0, 300));
      return outcome.result?.result?.value;
    };
    const capture = async (suffix) => {
      const metrics = await send('Page.getLayoutMetrics');
      const width = Math.ceil(metrics.result.cssContentSize.width);
      const height = Math.ceil(metrics.result.cssContentSize.height);
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.max(width, 480), height: Math.max(height, 320), scale: 1 } });
      const pngPath = path.join(OUT_DIR, name + suffix + '.png');
      writeFileSync(pngPath, Buffer.from(shot.result.data, 'base64'));
      return { pngPath, width, height };
    };
    const base = await capture('');
    if (keepOpen !== true) socket.close();
    return { consoleErrors, ...base, evaluate, send, socket, capture };
  }

  for (const [file, name] of Object.entries(pages)) {
    try {
      const outcome = await screenshot(file, name);
      check('browser/' + name + '/rendered', outcome.width > 0 && outcome.height > 0, 'content ' + outcome.width + 'x' + outcome.height + ' -> ' + path.basename(outcome.pngPath));
      check('browser/' + name + '/no-js-errors', outcome.consoleErrors.length === 0, outcome.consoleErrors.length === 0 ? 'no console errors / exceptions' : outcome.consoleErrors.join(' | ').slice(0, 400));
    } catch (error) {
      check('browser/' + name + '/rendered', false, error.message);
    }
  }

  // 3. destructive-action confirmation flow (real clicks + real DOM assertions) --
  try {
    const page = await screenshot('bindings.html', 'confirm', true);
    const modalHidden = await page.evaluate('document.getElementById("confirm-mask").hidden');
    check('confirm/initially-hidden', modalHidden === true, 'confirmation layer is closed on load');

    // Click the first "吊销此设备" (danger) button.
    await page.evaluate('document.querySelectorAll("[data-action=\\"device\\"]")[0].click()');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const opened = await page.evaluate('document.getElementById("confirm-mask").hidden === false');
    check('confirm/opens-on-click', opened === true, 'clicking the danger button opens the modal');

    const submitDisabledBefore = await page.evaluate('document.getElementById("confirm-submit").disabled');
    check('confirm/submit-blocked-initially', submitDisabledBefore === true, 'submit stays disabled until the operator confirms');

    const expectValue = await page.evaluate('document.querySelectorAll("[data-action=\\"device\\"]")[0].getAttribute("data-expect")');
    // Checkbox only -> still blocked.
    await page.evaluate('document.getElementById("confirm-check").checked = true; document.getElementById("confirm-check").dispatchEvent(new Event("change"))');
    const afterCheckbox = await page.evaluate('document.getElementById("confirm-submit").disabled');
    check('confirm/checkbox-alone-not-enough', afterCheckbox === true, 'checkbox alone does not enable submit (typed name still required)');

    // Wrong name -> still blocked.
    await page.evaluate('(function(){ var el = document.getElementById("confirm-input"); el.value = "wrong name"; el.dispatchEvent(new Event("input")); })()');
    const afterWrongName = await page.evaluate('document.getElementById("confirm-submit").disabled');
    check('confirm/wrong-name-not-enough', afterWrongName === true, 'mismatched typed name does not enable submit');

    // Correct name -> enabled.
    await page.evaluate('(function(){ var el = document.getElementById("confirm-input"); el.value = ' + JSON.stringify(expectValue) + '; el.dispatchEvent(new Event("input")); })()');
    const afterCorrect = await page.evaluate('document.getElementById("confirm-submit").disabled');
    check('confirm/correct-name-enables', afterCorrect === false, 'checkbox + exact name ("' + expectValue + '") enables submit');

    const modalShot = await page.capture('-modal');
    check('confirm/modal-screenshot', modalShot.width > 0, 'modal captured -> ' + path.basename(modalShot.pngPath));

    // Escape closes without acting.
    await page.evaluate('document.getElementById("confirm-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
    await new Promise((resolve) => setTimeout(resolve, 150));
    const closed = await page.evaluate('document.getElementById("confirm-mask").hidden');
    check('confirm/escape-closes', closed === true, 'Escape dismisses the modal without revoking');
    page.socket.close();
  } catch (error) {
    check('confirm/flow', false, error.message);
  }

  child.kill();
  await new Promise((resolve) => setTimeout(resolve, 300));
  server.close();
}

writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify({ ok: results.every((entry) => entry.ok), checks: results }, null, 2), 'utf8');
const failed = results.filter((entry) => !entry.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
console.log('artifacts: ' + OUT_DIR);
if (failed.length > 0) {
  console.error('FAILED: ' + failed.map((entry) => entry.id).join(', '));
  process.exitCode = 1;
}
