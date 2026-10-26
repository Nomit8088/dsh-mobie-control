/** Node 24 raw-CDP splash checks + deterministic PNG. No npm dependencies. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { generateSplashPreview, previewDirectory } from './splash.mjs';

assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Node 24 or later is required');
const { path, provenance } = await generateSplashPreview();
const checks = [];
function check(name, value) { assert.ok(value, name); checks.push(name); console.log('PASS ' + name); }
const html = await readFile(path, 'utf8');
const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].filter((match) => !match[1].includes('application/json'));
check('standalone inline animation script parses', scripts.length === 1 && scripts.every((match) => { new Function(match[2]); return true; }));
check('original open and closed PNG bytes embedded exactly', ['open', 'closed'].every((name, index) => {
  const images = [...html.matchAll(/src="data:image\/png;base64,([^"]+)"/g)];
  return createHash('sha256').update(Buffer.from(images[index][1], 'base64')).digest('hex') === provenance[name];
}));
check('HTML has no external runtime scripts or stylesheets', !/<script[^>]+src=|<link[^>]+href=/i.test(html));
const browser = [process.env.UI_PREVIEW_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((candidate) => candidate && existsSync(candidate));
assert.ok(browser, 'Set UI_PREVIEW_BROWSER to an installed Edge/Chromium executable');
const profile = await mkdtemp(join(tmpdir(), 'dsh-splash-preview-'));
const child = spawn(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
let socket;
let requestId = 0;
const pending = new Map();
const errors = [];
const network = [];
let spawnError;
child.on('error', (error) => { spawnError = error; });
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result?.value;
}
async function navigate(query = '') {
  await send('Page.navigate', { url: pathToFileURL(path).href + query });
  for (let index = 0; index < 100; index++) {
    if (await evaluate('Boolean(window.splashPreview?.ready)')) return;
    await delay(50);
  }
  throw new Error('Splash page did not decode its embedded assets');
}
async function metrics(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}
async function click(selector) { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function snapshot() { return evaluate('window.splashPreview.snapshot()'); }
async function waitFrames(ms = 160) { await evaluate(`new Promise(resolve => setTimeout(resolve, ${ms}))`); }
async function layerSnapshot() {
  return evaluate(`(() => {
    const stage = document.querySelector('[data-stage="live"]');
    return [...stage.querySelectorAll('.bubble-slot')].map(el => ({
      text: el.textContent, opacity: Number(getComputedStyle(el).opacity),
      transform: getComputedStyle(el).transform,
      y: new DOMMatrixReadOnly(getComputedStyle(el).transform).m42,
      background: getComputedStyle(el.querySelector('.bubble')).backgroundColor,
      border: getComputedStyle(el.querySelector('.bubble')).borderTopColor,
    }));
  })()`);
}
async function layoutSnapshot() {
  return evaluate(`(() => {
    const stage = document.querySelector('[data-stage="live"]');
    const bounds = stage.getBoundingClientRect();
    const mascot = stage.querySelector('.performance').getBoundingClientRect();
    const offenders = [...document.querySelectorAll('main,.live-grid,.live-panel,.transport,.storyboard,.frame,.phone,input')].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width && (r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1);
    }).map(el => el.className || el.tagName);
    const bubblesFit = [...stage.querySelectorAll('.bubble-slot')].every(el => {
      if (Number(getComputedStyle(el).opacity) < .01) return true;
      const r = el.querySelector('.bubble').getBoundingClientRect();
      return r.left >= bounds.left && r.right <= bounds.right && r.top >= bounds.top && r.bottom <= bounds.bottom;
    });
    return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, offenders, bubblesFit,
      phone: { width: bounds.width, height: bounds.height, color: getComputedStyle(stage).backgroundColor },
      upperRight: [...stage.querySelectorAll('.bubble-slot')].every(el => {
        if (Number(getComputedStyle(el).opacity) < .01) return true;
        const r = el.querySelector('.bubble').getBoundingClientRect();
        return r.left > (mascot.left + mascot.right) / 2 && r.bottom < mascot.top + mascot.height * .2 && r.width <= 157;
      }),
      centered: Math.abs((mascot.left + mascot.right - bounds.left - bounds.right) / 2) < 1 && Math.abs((mascot.top + mascot.bottom - bounds.top - bounds.bottom) / 2) < 1,
    };
  })()`);
}
try {
  let port;
  for (let index = 0; index < 150; index++) {
    if (spawnError) throw spawnError;
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (port) break; } catch { /* Owned browser is starting. */ }
    await delay(100);
  }
  assert.ok(port, 'browser exposes its debugging endpoint');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', (event) => {
    const value = JSON.parse(event.data);
    if (value.id && pending.has(value.id)) {
      const item = pending.get(value.id); pending.delete(value.id); clearTimeout(item.timer);
      if (value.error) item.reject(new Error(JSON.stringify(value.error))); else item.resolve(value.result);
    }
    if (value.method === 'Runtime.exceptionThrown') errors.push(value.params.exceptionDetails.exception?.description ?? value.params.exceptionDetails.text);
    if (value.method === 'Runtime.consoleAPICalled' && value.params.type === 'error') errors.push(value.params.args.map((arg) => arg.value ?? arg.description).join(' '));
    if (value.method === 'Network.requestWillBeSent') network.push(value.params.request.url);
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await metrics(1200, 1000);
  await navigate('?time=0');
  const constants = await evaluate('window.splashPreview.constants');
  check('shared entrance, breathing and lyric timing constants match the app', constants.entrance === 700 && constants.amplitude === .018 && constants.transition === 380 && constants.period === 3360);
  check('zero-time entrance starts transparent at source scale', (await snapshot()).sample.entranceOpacity === 0 && (await snapshot()).sample.entranceScale === .62);
  await evaluate('window.splashPreview.seek(350)');
  check('entrance interpolates opacity midway', (await snapshot()).sample.entranceOpacity === .5);
  await evaluate('window.splashPreview.seek(700)');
  check('entrance settles exactly at 700 ms', (await snapshot()).sample.entranceOpacity === 1 && (await snapshot()).sample.entranceScale === 1);
  await evaluate('window.splashPreview.seek(2400)');
  check('breath reaches the requested 1.8 percent peak', Math.abs((await snapshot()).sample.breathe - 1.018) < 1e-9);
  await evaluate('window.splashPreview.seek(830)');
  check('blink uses the full closed PNG at its source-defined close time', (await snapshot()).sample.blink === 1 && await evaluate('Number(getComputedStyle(document.querySelector(\'[data-stage="live"] .closed-frame\')).opacity) === 1'));
  const midpoint = constants.songDelay + constants.songHold + constants.transition / 2;
  await evaluate(`window.splashPreview.seek(${midpoint - 60})`);
  const before = await layerSnapshot();
  await evaluate(`window.splashPreview.seek(${midpoint + 60})`);
  const after = await layerSnapshot();
  check('crossfade keeps two distinct lyric layers visible', before.length === 2 && before.every((layer) => layer.opacity > 0 && layer.opacity < 1) && before[0].text.includes('let me go 🎶') && before[1].text.includes('let me write 🎶'));
  check('both crossfade layers move upward as their opacities trade', after.every((layer, index) => layer.y < before[index].y) && after[0].opacity < before[0].opacity && after[1].opacity > before[1].opacity);
  check('speech bubbles use exact gray background and border colors', before.every((layer) => layer.background === 'rgb(28, 28, 31)' && layer.border === 'rgb(63, 63, 70)'));
  const motion = await evaluate('window.splashPreview.sample(1620)');
  check('singing interpolation reaches 4 px float and 2.5 degree tilt', motion.y === -4 && motion.tilt === -2.5);
  await click('#play');
  await waitFrames();
  check('play advances the animation clock', (await snapshot()).running && (await snapshot()).time > midpoint + 60);
  await click('#play');
  const paused = await snapshot();
  await waitFrames();
  check('pause stops the clock and cancels frame scheduling', (await snapshot()).time === paused.time && !(await snapshot()).frameScheduled);
  await evaluate('document.querySelector("#scrub").value = "2700"; document.querySelector("#scrub").dispatchEvent(new Event("input", { bubbles: true }))');
  check('scrubber selects an exact paused sample', (await snapshot()).time === 2700 && !(await snapshot()).running);
  await click('#replay');
  const replayed = await snapshot();
  check('replay resets the entrance and starts playback', replayed.running && replayed.time < 200);
  await click('#reduce');
  const still = await snapshot();
  await waitFrames();
  const stillAfter = await snapshot();
  check('reduce-motion control freezes a settled open-eyed first-lyric frame', still.reduced && !still.running && !still.frameScheduled && still.sample.entranceScale === 1 && still.sample.breathe === 1 && still.sample.blink === 0 && still.sample.tilt === 0 && JSON.stringify(still) === JSON.stringify(stillAfter));
  check('reduced motion disables playback and scrubbing controls', await evaluate('document.querySelector("#play").disabled && document.querySelector("#replay").disabled && document.querySelector("#scrub").disabled'));
  await click('#reduce');
  await evaluate(`window.splashPreview.seek(${midpoint})`);
  await metrics(320, 760);
  const narrow = await layoutSnapshot();
  console.log('320px layout:', JSON.stringify(narrow));
  check('320px viewport has no page, stage or control overflow', narrow.documentWidth === 320 && narrow.offenders.length === 0 && narrow.bubblesFit && narrow.centered);
  check('mobile stage stays pure black with its avatar centered', narrow.phone.color === 'rgb(0, 0, 0)' && narrow.centered);
  check('compact speech bubble sits at the upper right of the avatar', narrow.upperRight);
  const verseCount = await evaluate('window.splashPreview.verseCount');
  const seenVerses = new Set();
  for (let verse = 0; verse < verseCount; verse++) {
    await evaluate(`window.splashPreview.setVerse(${verse})`);
    seenVerses.add(JSON.stringify((await layerSnapshot()).map(layer => layer.text)));
    for (const time of [1450, midpoint, 2700]) {
      await evaluate(`window.splashPreview.seek(${time})`);
      const layout = await layoutSnapshot();
      check(`verse ${verse + 1} fits the upper-right bubble at ${time} ms on a narrow screen`, layout.bubblesFit && layout.upperRight);
    }
  }
  check('all ten song couplets are distinct', verseCount === 10 && seenVerses.size === verseCount);
  await evaluate(`window.splashPreview.setVerse(0); window.splashPreview.seek(${midpoint})`);
  await metrics(844, 390);
  const landscape = await layoutSnapshot();
  console.log('Landscape layout:', JSON.stringify(landscape));
  check('landscape stage and controls fit with no overflow', landscape.documentWidth === 844 && landscape.offenders.length === 0 && landscape.bubblesFit && landscape.centered && landscape.phone.width > landscape.phone.height);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await navigate();
  const osStill = await snapshot();
  await waitFrames();
  check('OS reduced-motion preference freezes from first render', osStill.reduced && !osStill.running && !osStill.frameScheduled && JSON.stringify(osStill) === JSON.stringify(await snapshot()));
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await metrics(1440, 1120);
  await navigate('?mode=storyboard');
  check('storyboard has four fixed moments including the two-layer crossfade', await evaluate('document.querySelectorAll(".frame").length === 4 && document.querySelectorAll(\'[data-stage="frame-03"] .bubble-slot\').length === 2 && [...document.querySelectorAll(\'[data-stage="frame-03"] .bubble-slot\')].every(el => Number(getComputedStyle(el).opacity) === .5)'));
  check('storyboard captions sit outside every phone', await evaluate('[...document.querySelectorAll(".frame")].every(el => el.querySelector("figcaption").getBoundingClientRect().top >= el.querySelector(".phone").getBoundingClientRect().bottom)'));
  const height = await evaluate('Math.ceil(document.documentElement.scrollHeight)');
  await metrics(1440, Math.max(1120, height));
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const png = Buffer.from(shot.data, 'base64');
  check('storyboard screenshot is a valid full-width PNG', png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 1440 && png.readUInt32BE(20) >= height);
  await waitFrames();
  const repeated = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  check('fixed storyboard produces byte-identical repeat captures', shot.data === repeated.data);
  const pngPath = join(previewDirectory, 'splash-storyboard.png');
  await writeFile(pngPath, png);
  check('standalone preview makes no HTTP requests', network.every((url) => !/^https?:/i.test(url)));
  check('browser reports no script or console errors', errors.length === 0);
  console.log(`Verified ${checks.length} splash checks using ${browser}`);
  console.log('HTML: ' + path);
  console.log('PNG: ' + pngPath);
  console.log('Source/asset SHA-256: ' + JSON.stringify(provenance));
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    try { await send('Browser.close'); } catch { /* Browser may close before the reply. */ }
    socket.close();
  }
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('browser closed')); }
  if (child.exitCode === null) {
    child.kill();
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(2000)]);
  }
  // Only this mkdtemp-created profile is removed, never an existing browser profile.
  assert.ok(profile.startsWith(join(tmpdir(), 'dsh-splash-preview-')));
  try { await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (error) { console.warn('Owned browser profile cleanup deferred: ' + error.message); }
}
