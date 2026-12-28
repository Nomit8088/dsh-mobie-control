import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../../../docs/app/personal-demo.html', import.meta.url), 'utf8');

// Drive the actual embedded player with an injectable monotonic clock. No browser or network is required.
function player() {
  const nodes = new Map();
  function control(id) {
    const listeners = new Map();
    const node = {
      id, dataset: {}, style: { setProperty() {} }, hidden: false, innerHTML: '', textContent: '',
      setAttribute(k, value) { this[k] = String(value); },
      addEventListener(k, callback) { listeners.set(k, callback); },
      fire(k, e = {}) { listeners.get(k)?.({ target: this, preventDefault() {}, ...e }); },
      click() { if (!this.disabled) this.fire('click'); },
    };
    nodes.set(id, node);
    return node;
  }
  for (const [, id] of html.matchAll(/\bid="([\w-]+)"/g)) control(id);
  const document = Object.assign(control('document'), { getElementById: id => nodes.get(id) });
  let now = 0, serial = 0;
  const frames = new Map();
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document, performance: { now: () => now },
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
  }, { timeout: 1000 });
  const get = id => nodes.get(id);
  const tick = ms => {
    now += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const fn of callbacks) fn(now);
    assert.ok(frames.size <= 1, 'only one playback clock');
  };
  const key = key => document.fire('keydown', { key });
  const seek = ms => { get('seek').value = String(ms); get('seek').fire('input'); };
  return { get, tick, key, seek, position: () => Number(get('seek').value), playing: () => frames.size === 1 };
}

test('self-contained demo uses only local vector drawings, no real pairing material or automatic actions', () => {
  assert.match(html, /开发示意/);
  assert.match(html, /非真机录屏/);
  assert.match(html, /无法扫码/);
  assert.match(html, /prefers-reduced-motion:\s*reduce/);
  assert.match(html, /default-src 'none'/);
  const external = /\b(?:https?|wss?):|cetus-pair:|data:image|<audio|<video|<iframe|<canvas|<img\b|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|mediaDevices|@import|\b(?:src|href)\s*=\s*['"](?!#)|\burl\((?!#)/i;
  assert.equal(html.match(external)?.[0], undefined);
  assert.doesNotMatch(html, /\b(?:\d{1,3}\.){3}\d{1,3}\b|-----BEGIN|[\da-f]{40}/i);
  assert.match(html, /登录已有平台/);
  assert.match(html, /不要重发/);
});

test('each mode takes exactly thirty active seconds, including pause, long frame, replay and background suspension', () => {
  for (const mode of ['workbench', 'bot']) {
    const p = player();
    p.get(mode).click();
    assert.equal(p.position(), 0); assert.equal(p.playing(), false);
    p.get('play').click(); p.tick(4567); p.get('play').click();
    assert.equal(p.position(), 4567);
    p.tick(90_000); assert.equal(p.position(), 4567);
    p.get('play').click(); p.tick(25_432);
    assert.equal(p.position(), 29_999); assert.equal(p.playing(), true);
    p.tick(1); assert.equal(p.position(), 30_000); assert.equal(p.playing(), false);
    assert.equal(p.get('time').textContent, '00:30');
    p.get('replay').click(); assert.equal(p.position(), 0); assert.equal(p.playing(), true);
    p.tick(48_000); assert.equal(p.position(), 30_000); assert.equal(p.playing(), false);
    p.get('play').click(); p.tick(2300);
    p.get('document').hidden = true; p.get('document').fire('visibilitychange'); p.tick(8000);
    assert.equal(p.position(), 2300); assert.equal(p.playing(), false);
  }
});

test('step buttons, slider, keyboard, and mode changes all synchronize the two illustrations', () => {
  const p = player();
  const scene = () => ['headline', 'instruction', 'host', 'phone'].map(id => p.get(id).textContent + p.get(id).innerHTML).join(' ');
  for (const mode of ['workbench', 'bot']) {
    p.get(mode).click();
    const bot = mode === 'bot';
    assert.equal(p.get(mode)['aria-pressed'], 'true');
    assert.match(scene(), bot ? /Bot Runtime/ : /Bridge/);
    p.key('ArrowRight'); assert.match(scene(), /同一.*局域网/);
    p.get('next').click(); assert.match(scene(), bot ? /新建话题/ : /允许发消息/);
    p.get('next').click(); assert.match(p.get('headline').textContent, bot ? /连接我的 Bot/ : /连接我的电脑/);
    p.get('next').click(); assert.match(scene(), bot ? /扫描 Bot 配对码/ : /扫描电脑配对码/);
    p.get('next').click();
    const code = p.get('host').innerHTML.match(/>\s*(\d{3} ?\d{3})\s*</)?.[1];
    assert.ok(code); assert.ok(p.get('phone').innerHTML.includes(code)); assert.match(scene(), /拒绝/);
    p.get('next').click(); assert.match(scene(), /短码一致，同意配对/);
    assert.match(scene(), bot ? /输入「同意」/ : /核对一致，同意连接/);
    p.get('next').click(); assert.match(scene(), /发送/);
    p.get('next').click(); assert.match(scene(), bot ? /正在回复/ : /电脑已受理/);
    p.get('prev').click(); assert.match(scene(), /发送/);
    p.key('Home'); assert.equal(p.position(), 0);
    p.key(' '); p.tick(321); assert.equal(p.position(), 321);
    p.seek(17_000); assert.equal(p.playing(), false); assert.match(scene(), /六位/);
    p.get('document').fire('keydown', { key: 'ArrowLeft', target: p.get('seek') });
    assert.equal(p.position(), 16_000);
    p.get('steps').fire('click', { target: { closest: () => ({ dataset: { step: '2' } }) } });
    assert.equal(p.position(), 7000);
    p.key('End'); assert.equal(p.position(), 30000);
    p.get('play').click(); p.tick(851);
  }
  p.get('workbench').click(); assert.equal(p.position(), 0); assert.equal(p.playing(), false);
  assert.doesNotMatch(scene(), /Bot Runtime/);
});

test('the workbench finale checks the original request on the paired phone and computer, without exposing a request ID', () => {
  const p = player();
  p.key('End');
  assert.match(p.get('phone').innerHTML, /查看消息请求号/);
  assert.match(p.get('host').innerHTML, /已授权的手机/);
  assert.match(p.get('host').innerHTML, /核对消息受理/);
  assert.match(p.get('instruction').textContent, /查看消息请求号.*已授权的手机.*核对消息受理.*完整请求号/);
  assert.doesNotMatch(html, /\b[\da-f]{32}\b/i);
  p.get('showHost').click(); assert.equal(p.get('stage').dataset.view, 'host');
  p.get('showPhone').click(); assert.equal(p.get('stage').dataset.view, 'phone');
  p.get('bot').click(); p.key('End');
  assert.doesNotMatch(p.get('host').innerHTML + p.get('phone').innerHTML, /查看消息请求号|核对消息受理/);
});
