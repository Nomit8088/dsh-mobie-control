#!/usr/bin/env node
/**
 * Desktop-equivalent official owner client (P1 `DesktopOwner`, replicated from
 * tools/bridge-probe/bridge-probe.mjs). It is the same class of client as the
 * desktop browser: v1 token -> cookie -> WS /api/remote.mux -> $events, and
 * answers waterfall interactions through POST /api/$events/result.
 *
 * Needed by R4 (approval arbitration: desktop-first / mobile-first + cancel).
 * No device identity, no mobile/v1: it talks the official DSH owner API only.
 */
import WebSocket from 'ws';
import { progress } from './evidence.mjs';

export function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

export async function v1Cookie(tokenUrl) {
  const response = await fetch(tokenUrl, { redirect: 'manual' });
  const cookie = getSetCookies(response)
    .map((raw) => raw.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
  if (!cookie) throw new Error('v1 cookie exchange returned no Set-Cookie (HTTP ' + response.status + ')');
  return { cookie, status: response.status };
}

let desktopRpcSeq = 0;

export async function ownerRpc(httpBase, cookie, method, args) {
  desktopRpcSeq += 1;
  const rpcId = 'e2e-desktop-' + desktopRpcSeq;
  const response = await fetch(httpBase + '/api/' + method, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: args || {} } }),
  });
  const text = await response.text();
  let message;
  try { message = JSON.parse(text); } catch { throw new Error('owner RPC ' + method + ' non-JSON: ' + text.slice(0, 300)); }
  if (message.type !== 'server-response' || message.rpcId !== rpcId) throw new Error('owner RPC envelope mismatch');
  if (!message.result || message.result.ok !== true) throw new Error('owner RPC failed: ' + JSON.stringify(message.result && message.result.error));
  return message.result.value;
}

export class DesktopOwner {
  constructor(httpBase, tokenUrl, label) {
    this.httpBase = httpBase;
    this.tokenUrl = tokenUrl;
    this.label = label || 'desktop';
    this.cookie = undefined;
    this.ws = undefined;
    this.frames = [];
    this.waiters = [];
    this.clientId = undefined;
    this.streamId = 'events';
    this.closed = undefined;
    this.rawCount = 0;
  }

  async connect() {
    const cookieInfo = await v1Cookie(this.tokenUrl);
    this.cookie = cookieInfo.cookie;
    const wsUrl = this.httpBase.replace(/^http/, 'ws') + '/api/remote.mux';
    const ws = new WebSocket(wsUrl, { headers: { cookie: this.cookie } });
    this.ws = ws;
    ws.on('message', (raw) => this.onMessage(raw));
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason ? reason.toString() : '' };
      progress(this.label + ' owner WS closed code=' + code + ' reason=' + (reason ? reason.toString() : ''));
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        if (typeof waiter.reject === 'function') waiter.reject(new Error(this.label + ' owner WS closed code=' + code));
      }
    });
    ws.on('error', (error) => progress(this.label + ' owner WS error: ' + error.message));
    ws.on('unexpected-response', (request, response) => progress(this.label + ' owner WS upgrade rejected HTTP ' + response.statusCode));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(this.label + ' owner WS open timeout')), 15000);
      ws.once('open', () => { clearTimeout(timer); progress(this.label + ' owner WS open'); resolve(); });
      ws.once('error', (error) => { clearTimeout(timer); reject(error); });
      ws.once('unexpected-response', (request, response) => { clearTimeout(timer); reject(new Error(this.label + ' owner WS upgrade rejected HTTP ' + response.statusCode)); });
    });
    ws.send(JSON.stringify({ type: 'open', streamId: this.streamId, endpoint: '$events', payload: { args: {} } }));
    progress(this.label + ' owner sent $events open');
    const readyResult = await Promise.race([
      this.waitFor((value) => value.type === 'ready', 15000, 'ready').then((value) => ({ ready: value })),
      this.waitFor((value) => value.type === 'error', 15000, 'stream failure').then((value) => ({ failure: value }), () => null),
    ]);
    if (readyResult.failure !== undefined) throw new Error(this.label + ' owner $events failed: ' + JSON.stringify(readyResult.failure).slice(0, 600));
    this.clientId = readyResult.ready.clientId;
    progress(this.label + ' owner $events ready clientId=' + this.clientId);
    return this;
  }

  onMessage(raw) {
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch { return; }
    this.rawCount += 1;
    if (this.rawCount <= 5) progress(this.label + ' owner raw frame #' + this.rawCount + ': ' + JSON.stringify(frame).slice(0, 500));
    if (frame.type === 'error') {
      this.lastStreamError = frame.error || frame;
      progress(this.label + ' owner stream error: ' + JSON.stringify(frame).slice(0, 600));
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        if (typeof waiter.reject === 'function') waiter.reject(new Error(this.label + ' owner stream error: ' + JSON.stringify(frame).slice(0, 300)));
      }
      return;
    }
    if (frame.streamId !== this.streamId) return;
    if (frame.type === 'item') {
      frame.value.__at = Date.now();
      frame.value.__idx = this.frames.length;
      this.frames.push(frame.value);
      if (this.frames.length > 2000) this.frames.shift();
      for (const waiter of this.waiters.slice()) {
        if (waiter.predicate(frame.value)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame.value);
        }
      }
    }
  }

  waitFor(predicate, timeoutMs, label) {
    for (let index = 0; index < this.frames.length; index += 1) {
      if (predicate(this.frames[index])) return Promise.resolve(this.frames[index]);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: undefined };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'desktop frame')));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async answer(eventId, value) {
    desktopRpcSeq += 1;
    const body = {
      type: 'client-request',
      rpcId: 'e2e-desktop-answer-' + desktopRpcSeq,
      method: '$events/result',
      payload: { args: { clientId: this.clientId, eventId, outcome: { kind: 'result', value } } },
    };
    const response = await fetch(this.httpBase + '/api/$events/result', {
      method: 'POST',
      headers: { cookie: this.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text: text.slice(0, 300) };
  }

  close() {
    if (this.ws !== undefined) {
      try { this.ws.close(1000, 'e2e done'); } catch { /* ignore */ }
      this.ws = undefined;
    }
  }
}
