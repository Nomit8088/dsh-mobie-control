#!/usr/bin/env node
/**
 * Build the signed App release payload and publish it through the Gateway's
 * narrowly scoped App release service key.
 *
 * The command never uses the Web console session. It prepares the manifest with
 * the existing offline signer, stages the APK, uploads the matching manifest,
 * and asks Gateway to validate and publish the same release operation.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isPlatformBase64url, platformCanonicalJson } from '../../packages/mobile-protocol/src/index.ts';
import { main as prepareManifest } from './publish.mjs';

const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const RELEASE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION_ID = /^op_[A-Za-z0-9_-]{22}$/;
const ORIGIN = /^https:\/\/[^/?#@\\\s\x00-\x1f\x7f]+\/?$/i;
const FLAGS = new Set(['--origin', '--apk', '--aapt', '--secrets', '--key-file', '--notes', '--ttl-days', '--artifact-name',
  '--version-code', '--version-name', '--no-aapt', '--help']);

const HELP = `Usage: pnpm release:app --origin <https origin> --apk <path> [--secrets <dir>]
       [--aapt <path>] [--key-file <path>] [--notes TEXT] [--ttl-days N]
       [--artifact-name FILE] [--version-code N] [--version-name X]

Builds and self-verifies the signed manifest, then publishes the App release
through CETUS_APP_RELEASE_KEY. The Gateway key only permits App release actions.
The origin can also come from CETUS_PLATFORM_ORIGIN. The release key can come
from CETUS_APP_RELEASE_KEY or CETUS_APP_RELEASE_KEY_FILE.
`;

class AppReleaseError extends Error {}

export function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--') || !FLAGS.has(token)) throw new AppReleaseError('unsupported argument; see --help');
    if (token === '--no-aapt' || token === '--help') {
      if (values[token]) throw new AppReleaseError(`duplicate ${token}`);
      values[token] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new AppReleaseError(`${token} requires a value`);
    if (values[token] !== undefined) throw new AppReleaseError(`duplicate ${token}`);
    values[token] = value;
    index += 1;
  }
  return values;
}

function originUrl(origin, path) {
  if (typeof origin !== 'string' || !ORIGIN.test(origin)) {
    throw new AppReleaseError('--origin must be an HTTPS origin with no credentials, path, query, or fragment');
  }
  const parsed = new URL(origin);
  return new URL(path, parsed);
}

function releaseKey(options, env) {
  let key = env.CETUS_APP_RELEASE_KEY;
  if (!key && options['--key-file']) {
    try { key = readFileSync(resolve(options['--key-file']), 'utf8').trim(); } catch { throw new AppReleaseError('could not read --key-file'); }
  }
  if (!key && env.CETUS_APP_RELEASE_KEY_FILE) {
    try { key = readFileSync(resolve(env.CETUS_APP_RELEASE_KEY_FILE), 'utf8').trim(); }
    catch { throw new AppReleaseError('could not read CETUS_APP_RELEASE_KEY_FILE'); }
  }
  if (!key) throw new AppReleaseError('CETUS_APP_RELEASE_KEY is required');
  if (!isPlatformBase64url(key, 32)) throw new AppReleaseError('CETUS_APP_RELEASE_KEY must be a base64url-encoded 32-byte token');
  return key;
}

function forwardedArgs(options, outputDir) {
  const args = ['--out', outputDir, '--no-copy', '--quiet'];
  for (const flag of ['--aapt', '--secrets', '--notes', '--ttl-days', '--artifact-name', '--version-code', '--version-name']) {
    if (options[flag] !== undefined) args.push(flag, options[flag]);
  }
  if (options['--no-aapt']) args.push('--no-aapt');
  return args;
}

async function prepare(options) {
  if (!options['--apk']) throw new AppReleaseError('--apk is required');
  const apkPath = resolve(options['--apk']);
  if (!existsSync(apkPath)) throw new AppReleaseError('APK not found: ' + apkPath);
  const outputDir = mkdtempSync(join(tmpdir(), 'cetus-app-release-'));
  try {
    const status = await prepareManifest(['--apk', apkPath, ...forwardedArgs(options, outputDir)]);
    if (status !== 0) throw new AppReleaseError('manifest preparation failed');
    const manifestText = readFileSync(join(outputDir, 'manifest'), 'utf8');
    let manifest;
    try { manifest = JSON.parse(manifestText); } catch { throw new AppReleaseError('prepared manifest is invalid JSON'); }
    if (manifest?.kind !== 'apk-update' || !Number.isSafeInteger(manifest.versionCode)
      || typeof manifest.versionName !== 'string' || typeof manifest.fileUrl !== 'string'
      || !/^[0-9a-f]{64}$/.test(manifest.sha256) || !Number.isSafeInteger(manifest.sizeBytes)) {
      throw new AppReleaseError('prepared manifest is missing required App fields');
    }
    return { apkPath, manifestText: Buffer.from(manifestText), manifest, sizeBytes: statSync(apkPath).size };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

async function responseBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new AppReleaseError('Gateway response is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function postBytes(url, key, body, contentType, extraHeaders = {}) {
  const size = typeof body === 'string' ? statSync(body).size : body.byteLength;
  const request = httpsRequest(url, {
    method: 'POST', agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.2',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'Content-Type': contentType, 'Content-Length': String(size), ...extraHeaders },
  });
  request.setHeader('Authorization', `Bearer ${key}`);
  try {
    const response = new Promise((resolvePromise, reject) => {
      request.once('response', resolvePromise);
      request.once('error', reject);
    });
    // A JSON endpoint may reject before consuming the request body. Waiting for
    // the `end` callback after that response can hang a retry forever, so only
    // stream-file uploads are coupled to a body pipeline.
    const send = typeof body === 'string' ? pipeline(createReadStream(body), request) : (request.end(body), Promise.resolve());
    const [received, responseBytes] = await Promise.all([response, response.then(value => responseBody(value)), send]);
    return { status: received.statusCode ?? 0, body: responseBytes };
  } catch (error) {
    if (error instanceof AppReleaseError) throw error;
    throw new AppReleaseError('HTTPS request to Gateway failed');
  } finally {
    request.destroy();
  }
}

function parseResponse(result) {
  let value = null;
  if (result.body.length > 0) {
    try { value = JSON.parse(result.body.toString('utf8')); } catch { throw new AppReleaseError('Gateway returned invalid JSON'); }
  }
  if (result.status < 200 || result.status >= 300) {
    const code = typeof value?.error === 'string'
      ? `${value.error}${typeof value.operationId === 'string' ? ` (${value.operationId})` : ''}`
      : `HTTP ${result.status}`;
    throw new AppReleaseError(`Gateway rejected App release (${code})`);
  }
  return value;
}

async function postJson(url, key, body) {
  return parseResponse(await postBytes(url, key, Buffer.from(platformCanonicalJson(body), 'utf8'), 'application/json'));
}

async function getOperation(url, key) {
  const request = httpsRequest(url, {
    method: 'GET', agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.2',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { Authorization: `Bearer ${key}` },
  });
  try {
    const response = new Promise((resolvePromise, reject) => {
      request.once('response', resolvePromise);
      request.once('error', reject);
    });
    request.end();
    const [received, body] = await Promise.all([response, response.then(value => responseBody(value))]);
    if (received.statusCode === 404) return null;
    return parseResponse({ status: received.statusCode ?? 0, body });
  } catch (error) {
    if (error instanceof AppReleaseError) throw error;
    throw new AppReleaseError('HTTPS request to Gateway failed while checking the publish operation');
  } finally {
    request.destroy();
  }
}

async function retryIdempotent(action, attempts = 2) {
  let last;
  for (let index = 0; index < attempts; index += 1) {
    try { return await action(); } catch (error) {
      last = error;
      if (!(error instanceof AppReleaseError) || error.message !== 'HTTPS request to Gateway failed') throw error;
      if (index + 1 === attempts) throw error;
    }
  }
  throw last;
}

function validateReceipt(receipt, manifest, key) {
  if (!receipt || receipt.stored !== true || typeof receipt.releaseId !== 'string' || !RELEASE_ID.test(receipt.releaseId)
    || receipt.version !== manifest.versionName || receipt.versionCode !== manifest.versionCode
    || receipt.sha256 !== manifest.sha256 || receipt.sizeBytes !== manifest.sizeBytes) {
    throw new AppReleaseError('Gateway upload receipt does not match the prepared APK');
  }
  if (JSON.stringify(receipt).includes(key)) throw new AppReleaseError('Gateway returned the release credential');
  return receipt;
}

function operationId(releaseId, sha256) {
  return `op_${createHash('sha256').update(`${releaseId}\n${sha256}`).digest().subarray(0, 16).toString('base64url')}`;
}

export async function main(argv, io = process) {
  if (argv.length === 1 && argv[0] === '--help') {
    io.stdout.write(HELP);
    return 0;
  }
  try {
    const options = parseArgs(argv);
    const origin = options['--origin'] ?? process.env.CETUS_PLATFORM_ORIGIN;
    const key = releaseKey(options, process.env);
    const prepared = await prepare(options);
    const manifest = prepared.manifest;
    const receipt = validateReceipt(parseResponse(await retryIdempotent(() => postBytes(originUrl(origin, '/api/v1/releases/app/apk'), key,
      prepared.apkPath, 'application/vnd.android.package-archive', {
        'X-Cetus-Version': manifest.versionName,
        'X-Cetus-Version-Code': String(manifest.versionCode),
        'X-Cetus-Apk-Sha256': manifest.sha256,
      }))), manifest, key);
    if (manifest.sizeBytes !== prepared.sizeBytes) throw new AppReleaseError('prepared manifest size does not match the APK');
    parseResponse(await retryIdempotent(() => postBytes(originUrl(origin, `/api/v1/releases/items/${receipt.releaseId}/manifest`), key,
      prepared.manifestText, 'application/octet-stream')));
    // Derive the ID from the immutable release identity so rerunning the same
    // command after a lost response resumes the original operation.
    const id = operationId(receipt.releaseId, manifest.sha256);
    let operation;
    try {
      operation = await retryIdempotent(() => postJson(originUrl(origin, '/api/v1/releases/app/publish'), key,
        { releaseId: receipt.releaseId, operationId: id }));
    } catch (error) {
      // A lost response is recovered by the original deterministic ID. A 404
      // means the publish request never created an operation, so preserve the
      // original error instead of silently starting a new operation.
      const recovered = await getOperation(originUrl(origin, `/api/v1/releases/app/operations/${id}`), key);
      if (!recovered) throw error;
      operation = recovered;
    }
    if (!operation || operation.operationId !== id || operation.releaseId !== receipt.releaseId || operation.action !== 'publish') {
      throw new AppReleaseError('Gateway returned an invalid App release operation');
    }
    if (operation.phase !== 'reconciled') {
      throw new AppReleaseError(`App release did not reconcile (${operation.phase || 'unknown'}; operation ${id})`);
    }
    io.stdout.write(`${JSON.stringify({ published: true, releaseId: receipt.releaseId, version: manifest.versionName,
      versionCode: manifest.versionCode, sha256: manifest.sha256, operationId: id, phase: operation.phase })}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(`app release failed: ${error instanceof AppReleaseError ? error.message : 'unexpected error'}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
