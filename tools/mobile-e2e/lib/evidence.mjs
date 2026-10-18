#!/usr/bin/env node
/**
 * Evidence / step reporting for the mobile e2e harness.
 *
 * Mirrors the bridge-probe convention so the P1 and P2 evidence formats stay
 * comparable:
 *   - progress.log : one line per progress event (also echoed to stdout)
 *   - evidence.log : labelled pretty-printed JSON blocks (secrets redacted)
 *   - STEPS        : assertStep/step records collected into result.json
 *
 * Security: this module never writes a bearer token, Pairing URI (one-time
 * secret), cookie or private key into the logs. Signatures are not secrets and
 * are kept so wire-level evidence stays verifiable.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const nowIso = () => new Date().toISOString();

let UI = { evidencePath: '', progressPath: '' };
const STEPS = [];

export function initEvidence({ evidencePath, progressPath }) {
  UI = { evidencePath, progressPath };
  mkdirSync(path.dirname(evidencePath), { recursive: true });
  mkdirSync(path.dirname(progressPath), { recursive: true });
  writeFileSync(evidencePath, '');
  writeFileSync(progressPath, '');
  STEPS.length = 0;
}

export function getSteps() {
  return STEPS;
}

/** Progress line: stdout + progress.log. */
export function progress(line) {
  const text = '[' + nowIso() + '] ' + line;
  console.log(text);
  if (UI.progressPath) appendFileSync(UI.progressPath, text + '\n');
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------
const REDACTED = '[redacted]';
// Object keys whose values are secrets / one-time bearer material.
const SECRET_KEYS = new Set([
  'token',
  'cookie',
  'set-cookie',
  'authorization',
  'pairinguri',
  'pairing_uri',
  'pairingtarget',
  'privatekey',
  'privatekeyb64url',
  'privatekeypkcs8b64url',
  'identitymaterial',
]);

export function redactText(input) {
  let text = String(input);
  // ?token=..., &token=..., ?code=... / &c=... inside pairing URIs
  text = text.replace(/([?&](?:token|pairingcode)=)([^&\s"']+)/gi, (match, prefix, value) => prefix + value.slice(0, 4) + '...' + REDACTED);
  // JSON "token":"..." / "cookie":"..."
  text = text.replace(/("(?:token|cookie|pairingUri|privateKey[^"]*)"\s*:\s*)"[^"]*"/g, (match, prefix) => prefix + '"' + REDACTED + '"');
  // Bearer / basic auth header values
  text = text.replace(/((?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]+/gi, (match, prefix) => prefix + REDACTED);
  return text;
}

export function redactDeep(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (SECRET_KEYS.has(key.toLowerCase())) out[key] = REDACTED;
      else out[key] = redactDeep(value[key]);
    }
    return out;
  }
  return value;
}

/** Deep-copy a fixture payload, removing every secret-bearing key. */
export function sanitizeFixture(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeFixture(item, seen));
  const out = {};
  for (const key of Object.keys(value)) {
    if (SECRET_KEYS.has(key.toLowerCase())) continue;
    out[key] = sanitizeFixture(value[key], seen);
  }
  return out;
}

export function truncate(value, max) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return undefined;
  return text.length <= max ? text : text.slice(0, max) + '...[+' + (text.length - max) + ']';
}

/** Append one labelled evidence block; data is redacted and never fails the run. */
export function evidence(label, data) {
  const payload = typeof data === 'string' ? redactText(data) : JSON.stringify(redactDeep(data), null, 2);
  if (UI.evidencePath) {
    appendFileSync(UI.evidencePath, '\n===== ' + nowIso() + ' | ' + label + ' =====\n' + payload + '\n');
  }
  progress('EVIDENCE ' + label);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------
export class StepFailure extends Error {
  constructor(id, detail, extra) {
    super('STEP FAILED ' + id + ': ' + detail);
    this.name = 'StepFailure';
    this.stepId = id;
    this.detail = detail;
    this.extra = extra;
  }
}

export function step(id, status, detail, extra) {
  const entry = { id, status, detail, extra: redactDeep(extra || {}), at: nowIso() };
  STEPS.push(entry);
  progress('STEP ' + String(status).toUpperCase() + ' ' + id + ': ' + truncate(String(detail), 600));
  return entry;
}

/** Fails hard (throws) on a false condition, records the step either way. */
export function assertStep(id, condition, detail, extra) {
  if (!condition) {
    step(id, 'fail', detail, extra);
    throw new StepFailure(id, detail, extra);
  }
  return step(id, 'pass', detail, extra);
}

/** Records a step without asserting (for observations that are not pass/fail). */
export function noteStep(id, detail, extra) {
  return step(id, 'note', detail, extra);
}
