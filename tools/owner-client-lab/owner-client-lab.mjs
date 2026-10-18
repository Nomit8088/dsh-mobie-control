#!/usr/bin/env node
/**
 * owner-client-lab - real-process verification of the DSH "internal owner client".
 *
 * Background (docs/implementation-facts.md D3, B3):
 *   The P1 mobile bridge wants to reuse the OFFICIAL broadcast-answer channel of
 *   the DSH Gateway instead of registering a competing Cordis waterfall listener.
 *   The proposed path is: inside the Host plugin process, act as a loopback owner
 *   client:
 *
 *     GET /connect?token=<launchToken>&interactions=answer   (=> v2 API cookie)
 *     WS  /api/remote.mux  (Cookie)  -> open "$events"  -> wait for "ready"
 *     <approval/request | user-questions/request> waterfall frames arrive
 *     POST /api/$events/result  {clientId, eventId, outcome}
 *
 *   This script proves (or disproves) that path against a REAL dsh process and
 *   records the exact wire frames. Nothing here is mocked: the approvals are
 *   produced by a real Agent turn that asks the sandbox for an escalation, and
 *   the answers come back through the real Gateway arbitration code.
 *
 * Usage (from the repo root):
 *   node tools/owner-client-lab/owner-client-lab.mjs [--port 3998] [--no-question] [--no-reconnect]
 *
 * What it does:
 *   1. spawns "dsh --profile web --port <3998|3997> --no-open", parses the token URL
 *   2. exchanges that launch token for the v1 browser cookie (GET /?token=)
 *   3. exchanges it for the v2 owner-api cookie (GET /connect?...&interactions=answer)
 *   4. opens WS /api/remote.mux with the v2 cookie, opens $events, records "ready"
 *   5. creates a Session, opens session/follow, prompts the Agent to call the shell
 *      tool with sandbox_permissions=danger-full-access so a REAL approval/request
 *      is broadcast; answers it through POST /api/$events/result
 *   6. arbitration: second owner client B (v1 browserPeer, the "desktop" peer),
 *      second approval, A answers first, B must receive {type:'cancel',eventId},
 *      B's late answer must be a silent no-op
 *   7. user questions: prompts ask_user_question, answers the open waterfall
 *      with {answers:[...]}
 *   8. reconnect / pending redelivery: while an approval is pending, drop client A
 *      and connect a fresh owner client C; C must receive the SAME eventId and be
 *      able to settle it (proves eventId is the pending identity, clientId is not)
 *   9. kills the dsh process tree, confirms the port is released
 *
 * Outputs (never touches anything outside the lab scope):
 *   .tmp/lab-owner-client/evidence.log    full sanitized wire frames
 *   .tmp/lab-owner-client/result.json     structured step results
 *   .tmp/lab-owner-client/progress.log    append-only progress trail
 *   .tmp/lab-owner-client/dsh-{stdout,stderr}.log
 *
 * Exit code 0 = every CORE step passed (spawn/cookie/ws/ready/approval-answer/
 * session-completion/arbitration). Optional steps (question/redelivery) are
 * reported in result.json even when they fail.
 */
import { spawn, execFile } from 'node:child_process';
import { createServer, connect as netConnect } from 'node:net';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'lab-owner-client');
const SESSION_WORKSPACE = path.join(OUT_DIR, 'workspace');
const PROGRESS_PATH = path.join(OUT_DIR, 'progress.log');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();
function truncate(value, max) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return undefined;
  return text.length <= max ? text : text.slice(0, max) + '...[+' + (text.length - max) + ' chars]';
}
function str(value) {
  return value === undefined || value === null ? String(value) : String(value);
}

// -- CLI ---------------------------------------------------------------------
const argv = process.argv.slice(2);
function flagValue(name, fallback) {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}
const OPT = {
  port: Number(flagValue('--port', '3998')),
  dshBin: flagValue('--dsh-bin', process.env.DSH_BIN || ''),
  question: !argv.includes('--no-question'),
  reconnect: !argv.includes('--no-reconnect'),
};

// -- progress + evidence -----------------------------------------------------
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SESSION_WORKSPACE, { recursive: true });
writeFileSync(PROGRESS_PATH, '');

function progress(line) {
  const text = '[' + nowIso() + '] ' + line;
  console.log(text);
  appendFileSync(PROGRESS_PATH, text + '\n');
}

const STEPS = [];
function step(id, status, detail, extra) {
  const entry = { id: id, status: status, detail: detail, extra: extra || {}, at: nowIso() };
  STEPS.push(entry);
  progress('STEP ' + status.toUpperCase() + ' ' + id + ': ' + detail);
}

function sanitizeCookieLike(raw) {
  return String(raw).replace(/([A-Za-z0-9_.-]+)=([^;\s]+)/g, function (match, key, value) {
    return key + '=<' + value.slice(0, 8) + '...>(len ' + value.length + ')';
  });
}
function redactString(text) {
  return String(text)
    .replace(/([?&]token=)([^&\s"']+)/g, function (match, prefix, value) {
      if (value.indexOf('...') !== -1) return match; // already redacted (idempotent)
      return prefix + value.slice(0, 8) + '...(len ' + value.length + ')';
    })
    .replace(/(Cookie:\s*)([^\r\n]+)/gi, function (match, prefix, value) {
      return prefix + sanitizeCookieLike(value);
    });
}
function redact(input, keyHint) {
  if (typeof input === 'string') {
    if (/cookie|authorization/i.test(keyHint || '')) return sanitizeCookieLike(input);
    return redactString(input);
  }
  if (Array.isArray(input)) return input.map(function (item) { return redact(item, keyHint); });
  if (input && typeof input === 'object') {
    const out = {};
    for (const key of Object.keys(input)) out[key] = redact(input[key], key);
    return out;
  }
  return input;
}

const EVIDENCE = [];
function evidence(label, data) {
  const text = typeof data === 'string' ? redactString(data) : JSON.stringify(redact(data), null, 2);
  EVIDENCE.push('\n===== ' + nowIso() + ' | ' + label + ' =====\n' + text);
  progress('EVIDENCE ' + label);
}

// -- port helpers ------------------------------------------------------------
function isPortFree(port) {
  return new Promise(function (resolve) {
    const server = createServer();
    server.once('error', function () { resolve(false); });
    server.once('listening', function () { server.close(function () { resolve(true); }); });
    server.listen(port, '127.0.0.1');
  });
}
function isPortOpen(port) {
  return new Promise(function (resolve) {
    const socket = netConnect({ port: port, host: '127.0.0.1' });
    let settled = false;
    function done(open) {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    }
    socket.setTimeout(750);
    socket.once('connect', function () { done(true); });
    socket.once('timeout', function () { done(false); });
    socket.once('error', function () { done(false); });
  });
}
async function waitPortClosed(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return true;
    await sleep(250);
  }
  return !(await isPortOpen(port));
}

// -- dsh launcher ------------------------------------------------------------
function resolveDshBin() {
  const candidates = [];
  if (OPT.dshBin) candidates.push(OPT.dshBin);
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  candidates.push(path.join('C:', 'Users', 'nomit', 'AppData', 'Roaming', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  throw new Error('cannot locate dsh lib/bin.js (tried: ' + candidates.join(' | ') + '); pass --dsh-bin <path>');
}
function buildChildEnv() {
  const env = Object.assign({}, process.env);
  for (const key of ['DSH_WEB_URL', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_PROFILE', 'DSH_PROFILE_DIR']) delete env[key];
  env.NO_COLOR = '1';
  return env;
}
async function killTree(pid) {
  if (pid === undefined || pid === null) return { skipped: true };
  try {
    const result = await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return { pid: pid, ok: true, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  } catch (error) {
    return { pid: pid, ok: false, stdout: (error.stdout || '').trim(), stderr: (error.stderr || String(error.message)).trim() };
  }
}

async function launchDsh(port) {
  const dshBin = resolveDshBin();
  const child = spawn(process.execPath, [dshBin, '--profile', 'web', '--port', String(port), '--no-open'], {
    cwd: ROOT,
    env: buildChildEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  const outFile = path.join(OUT_DIR, 'dsh-stdout.log');
  const errFile = path.join(OUT_DIR, 'dsh-stderr.log');
  writeFileSync(outFile, '');
  writeFileSync(errFile, '');
  const outStream = createWriteStream(outFile, { flags: 'a' });
  const errStream = createWriteStream(errFile, { flags: 'a' });

  const urlPromise = new Promise(function (resolve, reject) {
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(new Error('timed out waiting for the printed dsh web URL (stdout ' + stdout.length + 'B, stderr ' + stderr.length + 'B)'));
    }, 240000);
    function settle(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }
    child.stdout.on('data', function (chunk) {
      stdout += chunk;
      outStream.write(chunk);
      const match = stdout.match(/https?:\/\/\S*[?&]token=\S+/);
      if (match) settle(match[0].replace(/[)>\]]+$/, ''));
    });
    child.stderr.on('data', function (chunk) {
      stderr += chunk;
      errStream.write(chunk);
    });
    child.once('error', function (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', function (code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('dsh exited before printing its URL (code=' + code + ' signal=' + signal + '); stderr tail:\n' + stderr.slice(-4000)));
    });
  });

  let tokenUrl;
  try {
    tokenUrl = await urlPromise;
  } catch (error) {
    await killTree(child.pid);
    child.stdout.destroy();
    child.stderr.destroy();
    outStream.end();
    errStream.end();
    throw error;
  }
  const parsed = new URL(tokenUrl);
  return {
    child: child,
    dshBin: dshBin,
    port: port,
    tokenUrl: tokenUrl,
    launchToken: parsed.searchParams.get('token'),
    httpBase: parsed.origin,
    tokenUrlRedacted: redactString(tokenUrl),
    stdoutTail: function () { return stdout.slice(-3000); },
    stderrTail: function () { return stderr.slice(-3000); },
    streams: { outStream: outStream, errStream: errStream },
  };
}

// -- HTTP helpers ------------------------------------------------------------
function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}
function cookieHeaderFromRaw(raws) {
  return raws
    .map(function (raw) { return raw.split(';')[0].trim(); })
    .filter(Boolean)
    .join('; ');
}

async function exchangeCookie(url, label) {
  const response = await fetch(url, { redirect: 'manual' });
  const raws = getSetCookies(response);
  evidence(label + ': HTTP cookie exchange', {
    requestUrl: redactString(url),
    httpStatus: response.status,
    location: response.headers.get('location'),
    setCookie: raws,
  });
  const cookie = cookieHeaderFromRaw(raws);
  if (!cookie) throw new Error(label + ': no Set-Cookie (HTTP ' + response.status + ')');
  return { cookie: cookie, raws: raws, status: response.status };
}

function summarizeLargeValue(value) {
  if (Array.isArray(value)) return { kind: 'array', length: value.length, firstKeys: value.length > 0 && value[0] && typeof value[0] === 'object' ? Object.keys(value[0]).slice(0, 20) : [] };
  if (value && typeof value === 'object') {
    const out = { kind: 'object', keys: Object.keys(value).slice(0, 20) };
    if (Array.isArray(value.items)) {
      out.items = value.items.length;
      out.labSession = value.items.filter(function (item) { return String(item.sessionId || '').indexOf('session-') === 0; }).map(function (item) {
        return { sessionId: item.sessionId, running: item.running, blank: item.blank, title: item.projections && item.projections.values ? item.projections.values.title : null };
      }).slice(-3);
    }
    return out;
  }
  return value;
}

let rpcSeq = 0;
async function rpc(httpBase, cookie, method, args, label) {
  const rpcId = 'lab-' + (++rpcSeq);
  const body = { type: 'client-request', rpcId: rpcId, method: method, payload: { args: args } };
  const response = await fetch(httpBase + '/api/' + method, {
    method: 'POST',
    headers: { cookie: cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let message;
  try {
    message = JSON.parse(text);
  } catch (error) {
    throw new Error((label || method) + ': HTTP ' + response.status + ' non-JSON response: ' + text.slice(0, 400));
  }
  const evidencePayload = { rpcId: rpcId, httpStatus: response.status, request: body, response: message };
  const evidenceSize = JSON.stringify(evidencePayload).length;
  if (evidenceSize > 20000) {
    evidence('RPC ' + method + (label ? ' [' + label + ']' : '') + ' (trimmed ' + evidenceSize + 'B payload)', {
      rpcId: rpcId,
      httpStatus: response.status,
      request: body,
      response: {
        type: message.type,
        rpcId: message.rpcId,
        resultOk: message.result && message.result.ok,
        resultSize: JSON.stringify(message.result).length,
        valueSummary: message.result && message.result.ok ? summarizeLargeValue(message.result.value) : message.result && message.result.error,
      },
    });
  } else {
    evidence('RPC ' + method + (label ? ' [' + label + ']' : ''), evidencePayload);
  }
  if (!response.ok) throw new Error((label || method) + ': HTTP ' + response.status + ': ' + text.slice(0, 400));
  if (!message || message.type !== 'server-response' || message.rpcId !== rpcId) {
    throw new Error((label || method) + ': envelope mismatch: ' + text.slice(0, 400));
  }
  if (!message.result || !message.result.ok) {
    throw new Error((label || method) + ': RPC failed: ' + JSON.stringify(message.result && message.result.error ? message.result.error : message.result).slice(0, 600));
  }
  return message.result.value;
}

// -- WS owner client ---------------------------------------------------------
class OwnerClient {
  constructor(label, httpBase, cookie) {
    this.label = label;
    this.httpBase = httpBase;
    this.cookie = cookie;
    this.ws = null;
    this.streams = new Map();
    this.streamSeq = 0;
    this.clientId = undefined;
    this.eventsHandle = null;
    this.closed = null;
  }

  connect() {
    const self = this;
    const wsBase = this.httpBase.replace(/^http/, 'ws');
    const ws = new WebSocket(wsBase + '/api/remote.mux', { headers: { cookie: this.cookie } });
    this.ws = ws;
    ws.on('message', function (raw) { self.onMessage(raw); });
    ws.on('close', function (code, reason) {
      self.closed = { code: code, reason: reason ? reason.toString() : '' };
      for (const handle of self.streams.values()) {
        handle.ended = true;
        for (const waiter of Array.from(handle.waiters)) waiter.reject(new Error('WS ' + self.label + ' closed (code=' + code + ')'));
        handle.waiters = [];
      }
    });
    ws.on('error', function (error) { progress('WS ' + self.label + ' error: ' + (error && error.message ? error.message : error)); });
    return new Promise(function (resolve, reject) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('WS ' + self.label + ' open timed out'));
      }, 15000);
      function finish(fn, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      }
      ws.once('open', function () { finish(resolve); });
      ws.once('error', function (error) { finish(reject, error); });
      ws.once('unexpected-response', function (request, response) {
        const error = new Error('WS ' + self.label + ' upgrade rejected HTTP ' + response.statusCode);
        error.statusCode = response.statusCode;
        finish(reject, error);
      });
    }).then(function () {
      progress('WS ' + self.label + ' connected: ' + wsBase + '/api/remote.mux');
    });
  }

  onMessage(raw) {
    let frame;
    try {
      frame = JSON.parse(raw.toString());
    } catch (error) {
      return;
    }
    const handle = this.streams.get(frame.streamId);
    if (!handle) {
      progress('WS ' + this.label + ': frame for unknown stream ' + JSON.stringify(frame).slice(0, 300));
      return;
    }
    if (frame.type === 'item') {
      const index = handle.items.length;
      handle.items.push(frame.value);
      for (const waiter of Array.from(handle.waiters)) {
        let matches = false;
        try {
          matches = Boolean(waiter.predicate(frame.value));
        } catch (error) {
          waiter.reject(error);
          continue;
        }
        if (matches) waiter.resolve({ value: frame.value, index: index });
      }
    } else if (frame.type === 'error') {
      handle.error = frame.error;
      handle.ended = true;
      for (const waiter of Array.from(handle.waiters)) waiter.reject(new Error('stream ' + handle.endpoint + ' error: ' + JSON.stringify(frame.error)));
      handle.waiters = [];
    } else if (frame.type === 'end') {
      handle.ended = true;
      for (const waiter of Array.from(handle.waiters)) waiter.reject(new Error('stream ' + handle.endpoint + ' ended'));
      handle.waiters = [];
    }
  }

  openStream(endpoint, payload) {
    const streamId = 's' + (++this.streamSeq);
    const handle = { streamId: streamId, endpoint: endpoint, items: [], waiters: [], ended: false, error: undefined };
    this.streams.set(streamId, handle);
    this.ws.send(JSON.stringify({ type: 'open', streamId: streamId, endpoint: endpoint, payload: payload }));
    return handle;
  }

  waitFor(handle, predicate, timeoutMs, label, sinceIndex) {
    const since = sinceIndex || 0;
    for (let i = since; i < handle.items.length; i += 1) {
      if (predicate(handle.items[i])) return Promise.resolve({ value: handle.items[i], index: i });
    }
    if (handle.ended) return Promise.reject(new Error('stream ' + handle.endpoint + ' already ended while waiting ' + label));
    const self = this;
    return new Promise(function (resolve, reject) {
      const waiter = {
        predicate: predicate,
        resolve: function (result) {
          clearTimeout(timer);
          removeWaiter();
          resolve(result);
        },
        reject: function (error) {
          clearTimeout(timer);
          removeWaiter();
          reject(error);
        },
      };
      function removeWaiter() {
        const index = handle.waiters.indexOf(waiter);
        if (index >= 0) handle.waiters.splice(index, 1);
      }
      const timer = setTimeout(function () {
        removeWaiter();
        reject(new Error('timeout after ' + timeoutMs + 'ms waiting for ' + label));
      }, timeoutMs);
      handle.waiters.push(waiter);
    });
  }

  async openEvents() {
    const handle = this.openStream('$events', { args: {} });
    const ready = await this.waitFor(handle, function (value) { return value && value.type === 'ready'; }, 15000, '$events ready');
    this.clientId = ready.value.clientId;
    this.eventsHandle = handle;
    evidence(this.label + ': $events ready frame', ready.value);
    progress(this.label + ': $events ready clientId=' + this.clientId + ' home=' + (ready.value.host ? ready.value.host.home : 'n/a'));
    return ready.value;
  }

  answerEvent(eventId, outcome) {
    return rpc(this.httpBase, this.cookie, '$events/result', { clientId: this.clientId, eventId: eventId, outcome: outcome }, this.label + ' answer ' + eventId.slice(0, 8));
  }

  close() {
    if (this.ws != null && this.ws.readyState === WebSocket.OPEN) this.ws.close();
  }
}

// -- follow stream helpers ---------------------------------------------------
const INTERESTING_EVENTS = new Set([
  'turn/start', 'turn/end', 'step/start', 'step/end', 'user/message', 'assistant/message',
  'tool/call', 'tool/result', 'approval/asked', 'approval/decided', 'approval/policy',
]);

function summarizeFollowEvent(event) {
  const base = { type: event.type, seq: event.seq, time: event.time };
  const data = event.data || {};
  if (event.type === 'user/message') {
    base.source = data.source ? data.source.kind : undefined;
    base.content = truncate(JSON.stringify(data.content !== undefined ? data.content : data.message), 600);
  } else if (event.type === 'assistant/message') {
    base.turn = data.turn;
    base.step = data.step;
    base.content = truncate(JSON.stringify(data.message && data.message.content), 800);
  } else if (event.type === 'tool/call') {
    base.callId = data.callId;
    base.name = data.name;
    base.arguments = truncate(String(data.arguments), 800);
  } else if (event.type === 'tool/result') {
    base.message = truncate(JSON.stringify(data.message), 900);
    base.error = data.error;
  } else if (event.type === 'approval/asked' || event.type === 'approval/decided' || event.type === 'approval/policy') {
    base.data = data;
  } else {
    base.data = data;
  }
  return base;
}

function followEventsSince(handle, sinceIndex) {
  const events = [];
  for (let i = sinceIndex; i < handle.items.length; i += 1) {
    const frame = handle.items[i];
    if (frame && frame.type === 'event' && frame.event && frame.event.type) events.push(frame.event);
  }
  return events;
}

function recordFollowEvents(label, events) {
  const interesting = events.filter(function (event) { return INTERESTING_EVENTS.has(event.type); }).map(summarizeFollowEvent);
  evidence(label + ': durable session events', interesting);
  return interesting;
}

function approvalPairCheck(events) {
  const asked = events.filter(function (event) { return event.type === 'approval/asked'; });
  const decided = events.filter(function (event) { return event.type === 'approval/decided'; });
  return {
    asked: asked.map(function (event) { return { id: event.data.id, toolName: event.data.toolName, callId: event.data.callId }; }),
    decided: decided.map(function (event) { return { id: event.data.id, outcome: event.data.outcome }; }),
    everyAskDecidedOnce: asked.every(function (event) {
      return decided.filter(function (entry) { return entry.data.id === event.data.id; }).length === 1;
    }),
    duplicateDecisions: asked
      .filter(function (event) { return decided.filter(function (entry) { return entry.data.id === event.data.id; }).length > 1; })
      .map(function (event) { return event.data.id; }),
  };
}

// -- prompts -----------------------------------------------------------------
const PROMPT_APPROVAL_1 = 'This is an automated wire-protocol test, not a real task. Please do exactly one thing: call the shell tool once, and this call MUST carry all three parameters below (do not omit any):\n- command (pwsh): "Write-Output owner-client-lab-ok"\n- sandbox_permissions: "danger-full-access"\n- justification: "owner-client lab: verify one approval round-trip"\nsandbox_permissions requests a one-shot sandbox escalation and therefore produces a real approval request; do not omit it or change its value. After the approval grants it, run the command and reply with the output in one sentence.';

const PROMPT_APPROVAL_1_RETRY = 'The previous turn did not produce a sandbox-escalation approval. Please call the shell tool again NOW with sandbox_permissions: "danger-full-access" and justification: "owner-client lab: verify one approval round-trip" (both are required to trigger the approval), command "Write-Output owner-client-lab-ok". Then reply with the output.';

const PROMPT_APPROVAL_2 = 'Continue the automated test (second approval): call the shell tool once more and this call MUST again pass sandbox_permissions: "danger-full-access" and justification: "owner-client lab: verify arbitration round-trip", with command "Write-Output owner-client-lab-arbitration". This must be a NEW approval request; wait for the approval before executing. Reply with the output in one sentence.';

const PROMPT_APPROVAL_2_RETRY = 'The previous turn produced no sandbox-escalation approval. Call the shell tool again right now with sandbox_permissions: "danger-full-access" and justification: "owner-client lab: verify arbitration round-trip" (required), command "Write-Output owner-client-lab-arbitration". Reply with the output.';

const PROMPT_QUESTION = 'Continue the automated test: call the ask_user_question tool with questions = [{"id":"lab-q1","question":"owner-client-lab test: choose A or B?","header":"Lab test","options":[{"label":"OptionA","description":"test option A"},{"label":"OptionB","description":"test option B"}]}]. Do not answer the question yourself; wait for my choice. After I answer, tell me in one sentence what I chose.';

const PROMPT_QUESTION_RETRY = 'The previous turn asked no user question. Please call the ask_user_question tool now with questions = [{"id":"lab-q1","question":"owner-client-lab test: choose A or B?","header":"Lab test","options":[{"label":"OptionA"},{"label":"OptionB"}]}] and wait for my answer.';

const PROMPT_REDELIVER = 'Continue the automated test (reconnect/redelivery): call the shell tool once more and this call MUST pass sandbox_permissions: "danger-full-access" and justification: "owner-client lab: verify pending redelivery after reconnect", with command "Write-Output owner-client-lab-redelivery". This is a new approval request; wait for the approval before executing. Reply with the output in one sentence.';

const PROMPT_REDELIVER_RETRY = 'The previous turn produced no sandbox-escalation approval. Call the shell tool again now with sandbox_permissions: "danger-full-access" and justification: "owner-client lab: verify pending redelivery after reconnect" (required), command "Write-Output owner-client-lab-redelivery". Reply with the output.';

// -- main --------------------------------------------------------------------
const state = {
  dsh: null,
  port: undefined,
  v1: null,
  v2: null,
  clientA: null,
  clientB: null,
  clientC: null,
  sessionId: undefined,
  followA: null,
  followB: null,
  approval1: null,
  approval2: null,
  question: null,
  redelivery: null,
  cleanup: null,
  coreOk: false,
};

async function sendPrompt(text, label) {
  return rpc(
    state.dsh.httpBase,
    state.v1.cookie,
    'session/prompt',
    { request: { requestId: randomUUID(), sessionId: state.sessionId, mode: 'queue', content: [{ type: 'text', text: text }] } },
    label,
  );
}

/** Send prompt attempts until the wanted waterfall frame shows up on the client. */
async function promptAndWaitFrame(client, attempts, predicate, waitMs, label) {
  const mark = client.eventsHandle.items.length;
  let lastError;
  for (let i = 0; i < attempts.length; i += 1) {
    progress(label + ': sending prompt attempt ' + (i + 1) + '/' + attempts.length);
    await sendPrompt(attempts[i], label + ' attempt ' + (i + 1));
    try {
      return await client.waitFor(client.eventsHandle, predicate, waitMs, label + ' attempt ' + (i + 1), mark);
    } catch (error) {
      lastError = error;
      if (i === attempts.length - 1) throw error;
      progress(label + ': attempt ' + (i + 1) + ' produced no waterfall frame (' + error.message + '); retrying');
    }
  }
  throw lastError;
}

function logDshLogsTail() {
  if (!state.dsh) return;
  evidence('dsh stdout tail', state.dsh.stdoutTail());
  if (state.dsh.stderrTail().trim() !== '') evidence('dsh stderr tail', state.dsh.stderrTail());
}

async function phase(id, core, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    step(id, 'pass', str(detail === undefined ? 'ok' : detail), { ms: Date.now() - started, core: core });
    return true;
  } catch (error) {
    step(id, 'fail', str(error && error.message ? error.message : error), { ms: Date.now() - started, core: core });
    evidence('STEP FAIL ' + id, { message: error && error.message, stack: error && error.stack });
    return false;
  }
}

async function cleanup() {
  progress('CLEANUP start');
  const result = { ws: [], taskkill: null, port: state.port, portReleased: null };
  for (const client of [state.clientA, state.clientB, state.clientC]) {
    if (client == null) continue;
    try {
      client.close();
      result.ws.push({ label: client.label, closed: true });
    } catch (error) {
      result.ws.push({ label: client.label, closed: false, error: String(error) });
    }
  }
  await sleep(500);
  if (state.dsh && state.dsh.child && state.dsh.child.pid !== undefined) {
    result.taskkill = await killTree(state.dsh.child.pid);
  }
  if (state.dsh && state.dsh.child) {
    await Promise.race([
      new Promise(function (resolve) { state.dsh.child.once('exit', resolve); }),
      sleep(8000),
    ]);
    state.dsh.streams.outStream.end();
    state.dsh.streams.errStream.end();
  }
  if (state.port !== undefined) {
    result.portReleased = await waitPortClosed(state.port, 15000);
    result.portStillOpen = !result.portReleased;
  }
  state.cleanup = result;
  evidence('cleanup', result);
  progress('CLEANUP done: taskkill=' + JSON.stringify(result.taskkill) + ' portReleased=' + result.portReleased);
  return result;
}

async function run() {
  // -- 0. preflight + spawn --------------------------------------------------
  const ports = [OPT.port, OPT.port - 1, OPT.port - 2].filter(function (port, index, all) { return port > 0 && all.indexOf(port) === index; });
  let port;
  for (const candidate of ports) {
    if (await isPortFree(candidate)) {
      port = candidate;
      break;
    }
  }
  if (port === undefined) throw new Error('no free port among ' + ports.join(', '));
  state.port = port;
  progress('preflight: chosen port ' + port + ' (requested ' + OPT.port + ')');

  await phase('spawn-dsh', true, async function () {
    state.dsh = await launchDsh(port);
    evidence('dsh spawn', {
      pid: state.dsh.child.pid,
      dshBin: state.dsh.dshBin,
      node: process.version,
      port: port,
      tokenUrl: state.dsh.tokenUrlRedacted,
      cwd: ROOT,
    });
    progress('dsh spawned pid=' + state.dsh.child.pid + ' tokenUrl=' + state.dsh.tokenUrlRedacted);
    return 'pid=' + state.dsh.child.pid + ' port=' + port + ' url=' + state.dsh.tokenUrlRedacted;
  });
  if (!state.dsh) throw new Error('dsh failed to start; aborting');

  // -- 1. cookies ------------------------------------------------------------
  await phase('v1-browser-cookie', true, async function () {
    state.v1 = await exchangeCookie(state.dsh.tokenUrl, 'v1 GET /?token');
    progress('v1 cookie acquired (HTTP ' + state.v1.status + '): ' + sanitizeCookieLike(state.v1.raws[0] || ''));
    return 'HTTP ' + state.v1.status + ', ' + state.v1.raws.length + ' Set-Cookie';
  });

  await phase('v2-api-cookie', true, async function () {
    const connectUrl = new URL('/connect', state.dsh.httpBase);
    connectUrl.searchParams.set('token', state.dsh.launchToken);
    connectUrl.searchParams.set('interactions', 'answer');
    state.v2 = await exchangeCookie(connectUrl.href, 'v2 GET /connect?interactions=answer');
    progress('v2 cookie acquired (HTTP ' + state.v2.status + '): ' + sanitizeCookieLike(state.v2.raws[0] || ''));
    return 'HTTP ' + state.v2.status + ', location=' + (state.v2.raws.length ? 'issued' : 'none');
  });

  // -- 2. WS mux + $events ready --------------------------------------------
  await phase('ws-events-ready', true, async function () {
    state.clientA = new OwnerClient('A(v2 owner)', state.dsh.httpBase, state.v2.cookie);
    await state.clientA.connect();
    const ready = await state.clientA.openEvents();
    return 'clientId=' + ready.clientId + ' host.home=' + (ready.host ? ready.host.home : 'n/a');
  });

  // -- 3. session create + follow -------------------------------------------
  await phase('session-create', true, async function () {
    const created = await rpc(state.dsh.httpBase, state.v1.cookie, 'session/create', { request: { cwd: SESSION_WORKSPACE } }, 'create lab session');
    state.sessionId = created.sessionId;
    progress('session created: ' + state.sessionId);
    return 'sessionId=' + state.sessionId;
  });

  await phase('session-follow', true, async function () {
    state.followA = state.clientA.openStream('session/follow', {
      args: { request: { address: { kind: 'session', sessionId: state.sessionId } } },
    });
    const snapshot = await state.clientA.waitFor(state.followA, function (value) { return value && value.type === 'snapshot'; }, 20000, 'follow snapshot');
    evidence('A: session/follow snapshot (trimmed)', {
      cursor: snapshot.value.cursor,
      records: Array.isArray(snapshot.value.records) ? snapshot.value.records.length : null,
      hasMore: snapshot.value.hasMore,
      header: snapshot.value.header,
    });
    return 'cursor=' + snapshot.value.cursor + ' records=' + (snapshot.value.records ? snapshot.value.records.length : 0);
  });

  // -- 4. approval #1: single owner client answers --------------------------
  await phase('approval-answer', true, async function () {
    const auditMark = state.followA.items.length;
    const frame = await promptAndWaitFrame(
      state.clientA,
      [PROMPT_APPROVAL_1, PROMPT_APPROVAL_1_RETRY],
      function (value) { return value && value.type === 'waterfall' && value.event === 'approval/request'; },
      150000,
      'approval #1',
    );
    state.approval1 = frame.value;
    evidence('A: approval/request waterfall frame #1 (verbatim)', frame.value);
    progress('approval #1 eventId=' + frame.value.eventId + ' toolName=' + (frame.value.request ? frame.value.request.toolName : '?'));

    const completionMark = state.followA.items.length;
    const outcome = { kind: 'result', value: 'allowed-once' };
    const answerResult = await state.clientA.answerEvent(frame.value.eventId, outcome);
    evidence('A: POST /api/$events/result #1 response', { eventId: frame.value.eventId, outcome: outcome, result: answerResult });

    await state.clientA.waitFor(
      state.followA,
      function (value) { return value && value.type === 'event' && value.event && value.event.type === 'turn/end'; },
      240000,
      'turn/end #1',
      completionMark,
    );
    const events = followEventsSince(state.followA, auditMark);
    const recorded = recordFollowEvents('prompt #1 turn', events);
    const audit = approvalPairCheck(events);
    evidence('prompt #1 audit pairs', audit);
    const toolCall = recorded.find(function (event) { return event.type === 'tool/call' && /pwsh|bash/i.test(String(event.name)); });
    const toolResult = recorded.find(function (event) { return event.type === 'tool/result'; });
    const assistant = recorded.filter(function (event) { return event.type === 'assistant/message'; }).at(-1);
    evidence('prompt #1 key results', { toolCall: toolCall, toolResult: toolResult, assistant: assistant, audit: audit });
    if (!audit.everyAskDecidedOnce) throw new Error('approval audit pair mismatch (an approval/asked did not settle exactly once)');
    if (!audit.decided.some(function (entry) { return entry.outcome === 'allowed-once'; })) throw new Error('no allowed-once approval/decided event');
    if (!toolCall) throw new Error('agent never produced a shell tool/call event');
    return 'eventId=' + frame.value.eventId + ' tool=' + toolCall.name + ' turn/end OK decided=' + JSON.stringify(audit.decided);
  });

  // -- 5. arbitration: second owner client B, A answers first ---------------
  await phase('arbitration', true, async function () {
    // B shares the v1 browser cookie => browserPeer, i.e. what the desktop Web UI uses.
    state.clientB = new OwnerClient('B(v1 browser peer / desktop-like)', state.dsh.httpBase, state.v1.cookie);
    await state.clientB.connect();
    const readyB = await state.clientB.openEvents();
    evidence('B: $events ready frame', readyB);

    state.followB = state.clientB.openStream('session/follow', {
      args: { request: { address: { kind: 'session', sessionId: state.sessionId } } },
    });
    await state.clientB.waitFor(state.followB, function (value) { return value && value.type === 'snapshot'; }, 20000, 'follow-B snapshot');

    // Try up to two prompts for a fresh approval, then find B's copy of the same event.
    const auditMark = state.followB.items.length;
    const bMark = state.clientB.eventsHandle.items.length;
    const frameA = await promptAndWaitFrame(
      state.clientA,
      [PROMPT_APPROVAL_2, PROMPT_APPROVAL_2_RETRY],
      function (value) { return value && value.type === 'waterfall' && value.event === 'approval/request'; },
      150000,
      'approval #2',
    );
    const frameB = await state.clientB.waitFor(
      state.clientB.eventsHandle,
      function (value) { return value && value.type === 'waterfall' && value.event === 'approval/request' && value.eventId === frameA.value.eventId; },
      15000,
      'approval/request #2 on B',
      bMark,
    );
    state.approval2 = { A: frameA.value, B: frameB.value };
    // NOTE: the waterfall frame itself carries NO clientId (only ready does); each delivery
    // is bound to the receiving connection's ready-frame clientId.
    evidence('A: approval/request waterfall frame #2', frameA.value);
    evidence('B: approval/request waterfall frame #2', frameB.value);
    evidence('approval #2 delivery correlation', {
      eventId: frameA.value.eventId,
      frameHasClientIdField: Object.prototype.hasOwnProperty.call(frameA.value, 'clientId'),
      deliveryClientIds: { A: state.clientA.clientId, B: state.clientB.clientId },
    });
    if (frameA.value.eventId !== frameB.value.eventId) throw new Error('A/B received different eventIds');
    if (state.clientA.clientId === state.clientB.clientId) throw new Error('A/B share one clientId');
    progress('approval #2 eventId=' + frameA.value.eventId + ' delivered to A(clientId=' + state.clientA.clientId + ') and B(clientId=' + state.clientB.clientId + ')');

    const outcome = { kind: 'result', value: 'allowed-once' };
    const answerResult = await state.clientA.answerEvent(frameA.value.eventId, outcome);
    evidence('A: POST /api/$events/result #2 response (first answer wins)', { eventId: frameA.value.eventId, outcome: outcome, result: answerResult });

    const cancelB = await state.clientB.waitFor(
      state.clientB.eventsHandle,
      function (value) { return value && value.type === 'cancel' && value.eventId === frameA.value.eventId; },
      30000,
      'cancel frame #2 on B',
    );
    evidence('B: cancel frame for the arbitration event (verbatim)', cancelB.value);
    progress('B received cancel for eventId=' + frameA.value.eventId + ' (frame=' + JSON.stringify(cancelB.value) + ')');

    // Late second answer must be accepted at HTTP level but change nothing.
    let lateResult = null;
    let lateError = null;
    try {
      lateResult = await state.clientB.answerEvent(frameA.value.eventId, { kind: 'result', value: 'rejected' });
    } catch (error) {
      lateError = String(error && error.message ? error.message : error);
    }
    evidence('B: late POST /api/$events/result for the already-settled event (expected silent no-op)', {
      eventId: frameA.value.eventId,
      httpResponseOk: lateError === null,
      rpcValue: lateResult === undefined ? null : lateResult,
      error: lateError,
    });

    const completionMark = state.followB.items.length;
    await state.clientB.waitFor(
      state.followB,
      function (value) { return value && value.type === 'event' && value.event && value.event.type === 'turn/end'; },
      240000,
      'turn/end #2',
      completionMark,
    );
    const events = followEventsSince(state.followB, auditMark);
    recordFollowEvents('prompt #2 turn', events);
    const audit = approvalPairCheck(events);
    evidence('prompt #2 audit pairs (single settlement)', audit);
    if (!audit.everyAskDecidedOnce) throw new Error('arbitration: an approval/asked did not settle exactly once');
    if (!audit.decided.some(function (entry) { return entry.outcome === 'allowed-once'; })) throw new Error('arbitration: no allowed-once decision');
    return 'eventId=' + frameA.value.eventId + '; A answered allowed-once; B got cancel; B late answer=' + (lateError === null ? 'HTTP ok:true (silently ignored)' : 'error:' + lateError) + '; asked=' + audit.asked.length + ' decided=' + audit.decided.length;
  });

  // -- 6. user questions (open waterfall) -----------------------------------
  if (OPT.question) {
    await phase('user-question', false, async function () {
      const client = state.clientA;
      const followHandle = state.followA;
      const auditMark = followHandle.items.length;
      const frame = await promptAndWaitFrame(
        client,
        [PROMPT_QUESTION, PROMPT_QUESTION_RETRY],
        function (value) { return value && value.type === 'waterfall' && value.event === 'user-questions/request'; },
        150000,
        'user question',
      );
      state.question = frame.value;
      evidence('A: user-questions/request waterfall frame (verbatim)', frame.value);
      const questions = Array.isArray(frame.value.request && frame.value.request.questions) ? frame.value.request.questions : [];
      if (questions.length === 0) throw new Error('user-questions request carried no questions');
      const answers = questions.map(function (question) {
        const options = Array.isArray(question.options) ? question.options : [];
        if (options.length > 0) return { id: question.id, selected: [options[0].label] };
        return { id: question.id, selected: [], custom: 'owner-client-lab automatic answer' };
      });
      const outcome = { kind: 'result', value: { answers: answers } };
      const completionMark = followHandle.items.length;
      const answerResult = await client.answerEvent(frame.value.eventId, outcome);
      evidence('A: POST /api/$events/result (user question)', { eventId: frame.value.eventId, outcome: outcome, result: answerResult });
      await client.waitFor(
        followHandle,
        function (value) { return value && value.type === 'event' && value.event && value.event.type === 'turn/end'; },
        240000,
        'turn/end #3',
        completionMark,
      );
      const events = followEventsSince(followHandle, auditMark);
      const recorded = recordFollowEvents('prompt #3 turn', events);
      const toolAsk = recorded.find(function (event) { return event.type === 'tool/call' && event.name === 'ask_user_question'; });
      evidence('prompt #3 question tool call', toolAsk || null);
      return 'eventId=' + frame.value.eventId + ' questions=' + questions.length + ' answered=' + JSON.stringify(answers);
    });
  } else {
    step('user-question', 'skip', 'disabled by --no-question');
  }

  // -- 7. reconnect + pending redelivery ------------------------------------
  if (OPT.reconnect) {
    await phase('reconnect-redelivery', false, async function () {
      const auditMark = state.followB.items.length;
      const frameA = await promptAndWaitFrame(
        state.clientA,
        [PROMPT_REDELIVER, PROMPT_REDELIVER_RETRY],
        function (value) { return value && value.type === 'waterfall' && value.event === 'approval/request'; },
        150000,
        'approval #4 redelivery',
      );
      evidence('A: approval/request waterfall frame #4 (before disconnect)', frameA.value);
      const oldClientId = state.clientA.clientId;
      state.clientA.close();
      await sleep(1200);
      progress('client A closed with eventId=' + frameA.value.eventId + ' still pending');

      let oldCookieResult;
      try {
        const stale = new OwnerClient('A-stale', state.dsh.httpBase, state.v2.cookie);
        await stale.connect();
        stale.close();
        oldCookieResult = 'unexpectedly connected';
      } catch (error) {
        oldCookieResult = 'rejected: ' + (error && error.message ? error.message : error);
      }
      evidence('reconnect probe with the ORIGINAL v2 cookie after socket close', { result: oldCookieResult });

      const connectUrl = new URL('/connect', state.dsh.httpBase);
      connectUrl.searchParams.set('token', state.dsh.launchToken);
      connectUrl.searchParams.set('interactions', 'answer');
      const v2c = await exchangeCookie(connectUrl.href, 'v2 GET /connect (reconnect C)');
      state.clientC = new OwnerClient('C(v2 reconnect)', state.dsh.httpBase, v2c.cookie);
      await state.clientC.connect();
      const readyC = await state.clientC.openEvents();
      evidence('C: $events ready frame (new clientId after reconnect)', readyC);
      const frameC = await state.clientC.waitFor(
        state.clientC.eventsHandle,
        function (value) { return value && value.type === 'waterfall' && value.event === 'approval/request'; },
        30000,
        'redelivered approval/request on C',
      );
      evidence('C: redelivered approval/request waterfall frame', frameC.value);
      evidence('redelivery correlation', {
        eventIdA: frameA.value.eventId,
        eventIdC: frameC.value.eventId,
        oldClientId: oldClientId,
        newClientId: state.clientC.clientId,
        frameHasClientIdField: Object.prototype.hasOwnProperty.call(frameC.value, 'clientId'),
      });
      if (frameC.value.eventId !== frameA.value.eventId) throw new Error('redelivery eventId mismatch: A=' + frameA.value.eventId + ' C=' + frameC.value.eventId);
      if (state.clientC.clientId === oldClientId) throw new Error('redelivered frame kept the old clientId');
      progress('redelivered pending event: same eventId=' + frameC.value.eventId + ', new clientId=' + state.clientC.clientId);

      const completionMark = state.followB.items.length;
      const answerResult = await state.clientC.answerEvent(frameC.value.eventId, { kind: 'result', value: 'allowed-once' });
      evidence('C: POST /api/$events/result for redelivered event', { eventId: frameC.value.eventId, result: answerResult });

      const cancelB = await state.clientB.waitFor(
        state.clientB.eventsHandle,
        function (value) { return value && value.type === 'cancel' && value.eventId === frameC.value.eventId; },
        30000,
        'cancel frame on B after C settled',
      );
      evidence('B: cancel frame after reconnect settlement', cancelB.value);

      await state.clientB.waitFor(
        state.followB,
        function (value) { return value && value.type === 'event' && value.event && value.event.type === 'turn/end'; },
        240000,
        'turn/end #4',
        completionMark,
      );
      const events = followEventsSince(state.followB, auditMark);
      recordFollowEvents('prompt #4 turn', events);
      const audit = approvalPairCheck(events);
      evidence('prompt #4 audit pairs', audit);
      if (!audit.everyAskDecidedOnce) throw new Error('redelivery: approval did not settle exactly once');
      state.redelivery = { eventId: frameA.value.eventId, oldClientId: oldClientId, newClientId: state.clientC.clientId, oldCookieResult: oldCookieResult, cancelB: cancelB.value };
      return 'same eventId=' + frameA.value.eventId + '; old cookie ' + oldCookieResult + '; new clientId=' + state.clientC.clientId + '; B cancel received';
    });
  } else {
    step('reconnect-redelivery', 'skip', 'disabled by --no-reconnect');
  }

  // -- 8. final session state ----------------------------------------------
  await phase('final-session-state', false, async function () {
    const list = await rpc(state.dsh.httpBase, state.v1.cookie, 'session/list', { _request: {} }, 'final session list');
    const items = (list && list.items) || [];
    const session = items.find(function (item) { return item.sessionId === state.sessionId; });
    evidence('final session/list row', session || null);
    if (!session) throw new Error('lab session missing from session/list');
    if (session.running) throw new Error('lab session still running after turns finished');
    return 'session running=' + session.running + ' blank=' + session.blank + ' title=' + (session.projections && session.projections.values ? session.projections.values.title : 'n/a');
  });

  logDshLogsTail();
  state.coreOk = STEPS.filter(function (entry) { return entry.extra && entry.extra.core; }).every(function (entry) { return entry.status === 'pass'; });
}

async function main() {
  let fatal = null;
  let exitCode = 1;
  try {
    await run();
  } catch (error) {
    fatal = error;
    evidence('FATAL', { message: error && error.message, stack: error && error.stack });
    logDshLogsTail();
  } finally {
    await cleanup();
    const summary = {
      lab: 'owner-client-lab',
      ranAt: nowIso(),
      node: process.version,
      port: state.port,
      dshPid: state.dsh && state.dsh.child ? state.dsh.child.pid : null,
      dshBin: state.dsh ? state.dsh.dshBin : null,
      sessionId: state.sessionId,
      coreOk: state.coreOk && fatal === null,
      fatal: fatal ? { message: fatal.message, stack: fatal.stack } : null,
      steps: STEPS,
      details: {
        approval1: state.approval1 ? { eventId: state.approval1.eventId, request: state.approval1.request } : null,
        arbitration: state.approval2 ? { eventId: state.approval2.A.eventId, requestA: state.approval2.A.request, requestB: state.approval2.B.request } : null,
        question: state.question ? { eventId: state.question.eventId, request: state.question.request } : null,
        redelivery: state.redelivery,
        cleanup: state.cleanup,
      },
      outputFiles: {
        evidence: path.relative(ROOT, path.join(OUT_DIR, 'evidence.log')),
        progress: path.relative(ROOT, PROGRESS_PATH),
        dshStdout: path.relative(ROOT, path.join(OUT_DIR, 'dsh-stdout.log')),
        dshStderr: path.relative(ROOT, path.join(OUT_DIR, 'dsh-stderr.log')),
      },
    };
    writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(summary, null, 2) + '\n');
    writeFileSync(
      path.join(OUT_DIR, 'evidence.log'),
      [
        '# owner-client-lab evidence log',
        '# generated ' + nowIso() + ' against dsh 0.2.1-rc.2 (real process, no mocks)',
        '# tokens/cookies are truncated to their first 8 characters; everything else is verbatim wire content',
        '# run settings: ' + JSON.stringify({ port: state.port, question: OPT.question, reconnect: OPT.reconnect, dshBin: state.dsh ? state.dsh.dshBin : OPT.dshBin }),
      ].join('\n') + EVIDENCE.join('\n') + '\n',
      'utf8',
    );
    progress('SUMMARY coreOk=' + summary.coreOk + ' steps=' + STEPS.map(function (entry) { return entry.id + ':' + entry.status; }).join(', '));
    progress('artifacts: ' + JSON.stringify(summary.outputFiles));
    console.log(JSON.stringify({ coreOk: summary.coreOk, steps: STEPS.map(function (entry) { return { id: entry.id, status: entry.status, detail: entry.detail }; }) }, null, 2));
    exitCode = summary.coreOk ? 0 : 1;
  }
  process.exitCode = exitCode;
  // Give piped stdout a beat to flush before exiting.
  setTimeout(function () { process.exit(exitCode); }, 500);
}

process.on('SIGINT', async function () {
  progress('SIGINT received, cleaning up');
  await cleanup();
  process.exit(130);
});

main();
