#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isPlatformBase64url } from '../../packages/mobile-protocol/src/platform.ts';
import { findAapt, readApkBadging } from './publish.mjs';

const UPLOAD_PATH = '/api/v1/releases/app/apk';
const KEY_ENV = 'CETUS_APK_UPLOAD_KEY';
const KEY_PATH_ENV = 'CETUS_APK_UPLOAD_KEY_DPAPI_PATH';
const MAX_APK_BYTES = 256 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 8 * 1024;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const RELEASE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FLAGS = new Set(['--origin', '--apk', '--aapt', '--key-file']);
const HELP = `Usage: pnpm release:upload --origin <https origin> --apk <path> [--aapt <path>] [--key-file <path>]

Uploads a locally built APK and prints the Gateway storage receipt as JSON.
The upload key comes from ${KEY_ENV} first. On Windows, the fallback is the
current user's DPAPI file at %LOCALAPPDATA%\\Cetus\\Credentials\\${KEY_ENV}.dpapi.
Use --key-file to select a different Windows DPAPI file. Other platforms use ${KEY_ENV}.
`;
const UNPROTECT_KEY = String.raw`
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $env:CETUS_APK_UPLOAD_KEY_DPAPI_PATH
if ($file.Length -gt 16384) { throw 'Invalid DPAPI file' }
$ciphertext = (Get-Content -LiteralPath $file.FullName -Raw).Trim()
if ($ciphertext -notmatch '\A01000000d08c9ddf0115d1118c7a00c04fc297eb(?:[0-9a-f]{2})+\z') { throw 'Invalid DPAPI ciphertext' }
$secure = ConvertTo-SecureString -String $ciphertext
$ptr = [IntPtr]::Zero
try {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))
} finally {
  if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  $secure.Dispose()
}
`;

// Only controlled diagnostics may reach the CLI, including when a peer echoes a credential.
class UploadError extends Error {}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!FLAGS.has(flag)) throw new UploadError('unsupported argument; see --help');
    if (Object.hasOwn(options, flag)) throw new UploadError(`duplicate ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new UploadError(`${flag} requires a value`);
    options[flag] = value;
  }
  if (!options['--origin']) throw new UploadError('--origin is required');
  if (!options['--apk']) throw new UploadError('--apk is required');
  return options;
}

function uploadUrl(origin) {
  if (/^https:\/\/[^/?#@\\\s\x00-\x1f\x7f]+\/?$/i.test(origin)) {
    const url = URL.parse(origin);
    if (url) return new URL(UPLOAD_PATH, url);
  }
  throw new UploadError('--origin must be an HTTPS origin with no credentials, path, query, or fragment');
}

function uploadKey(env, childEnv, keyFile) {
  let key = env[KEY_ENV];
  if (!key && process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const path = resolve(keyFile ?? join(localAppData, 'Cetus', 'Credentials', `${KEY_ENV}.dpapi`));
    const powershellDir = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
    // PowerShell 7 may put incompatible modules in the inherited module path.
    const powershellEnv = Object.fromEntries(Object.entries(childEnv)
      .filter(([name]) => !['PSMODULEPATH', KEY_PATH_ENV].includes(name.toUpperCase())));
    try {
      key = execFileSync(join(powershellDir, 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', UNPROTECT_KEY], {
        env: { ...powershellEnv, PSModulePath: join(powershellDir, 'Modules'), [KEY_PATH_ENV]: path },
        stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 10_000, maxBuffer: 1024, windowsHide: true,
      });
    } catch {
      throw new UploadError(`could not unlock the Windows DPAPI upload key; set ${KEY_ENV} or check the DPAPI file for this user`);
    }
  }
  if (!key) throw new UploadError(`${KEY_ENV} is required`);
  if (!isPlatformBase64url(key, 32)) throw new UploadError(`${KEY_ENV} must be a base64url-encoded 32-byte token`);
  return key;
}

async function readApk(apkPath, aaptPath, env) {
  const apk = await openAsBlob(apkPath).catch(() => {
    throw new UploadError('could not open the APK; check --apk');
  });
  if (apk.size === 0 || apk.size > MAX_APK_BYTES) throw new UploadError('APK size must be between 1 byte and 256 MiB');
  let badging;
  try {
    badging = readApkBadging(apkPath, aaptPath ?? findAapt(env), { env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new UploadError('aapt2 could not read the APK; check --aapt and --apk');
  }
  if (!badging) throw new UploadError('aapt2 not found; set ANDROID_HOME or ANDROID_SDK_ROOT, or pass --aapt');
  const { versionName: version, versionCode } = badging;
  if (version.length > 64 || !VERSION.test(version)) throw new UploadError('APK versionName must be a stable X.Y.Z version');
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
    throw new UploadError('APK versionCode must be an integer between 1 and 2100000000');
  }
  const hash = createHash('sha256');
  try {
    for await (const chunk of apk.stream()) hash.update(chunk);
  } catch {
    throw new UploadError('could not read the APK; check that it has not changed');
  }
  return { apk, metadata: { version, versionCode, sha256: hash.digest('hex'), sizeBytes: apk.size } };
}

async function readReceipt(response, metadata, key) {
  const { statusCode } = response;
  if (statusCode >= 300 && statusCode < 400) throw new UploadError(`Gateway redirected the upload (HTTP ${statusCode})`);
  if (statusCode !== 200) throw new UploadError(`Gateway rejected the upload (HTTP ${statusCode})`);

  const chunks = [];
  let size = 0;
  let receipt;
  try {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_RECEIPT_BYTES) throw new UploadError('Gateway receipt is too large');
      chunks.push(chunk);
    }
    receipt = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError('Gateway returned an invalid upload receipt');
  }
  if (receipt?.stored !== true || typeof receipt.releaseId !== 'string' || !RELEASE_ID.test(receipt.releaseId)
    || Object.entries(metadata).some(([field, value]) => receipt[field] !== value)) {
    throw new UploadError('Gateway upload receipt does not match the APK');
  }
  const output = JSON.stringify({ stored: true, releaseId: receipt.releaseId, ...metadata });
  if (output.includes(key)) throw new UploadError('Gateway returned an invalid upload receipt');
  return output;
}

async function uploadApk(url, apk, metadata, key) {
  const request = httpsRequest(url, {
    method: 'POST', agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.2',
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': metadata.sizeBytes,
      'X-Cetus-Version': metadata.version,
      'X-Cetus-Version-Code': metadata.versionCode,
      'X-Cetus-Apk-Sha256': metadata.sha256,
    },
  });
  // Keep authorization out of the request options printed by Node's HTTP debug logs.
  request.setHeader('Authorization', `Bearer ${key}`);
  try {
    const response = new Promise((resolveResponse, reject) => {
      request.once('response', resolveResponse);
      request.once('error', reject);
    });
    const [receipt] = await Promise.all([
      response.then(value => readReceipt(value, metadata, key)),
      pipeline(Readable.fromWeb(apk.stream()), request),
    ]);
    return receipt;
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError('HTTPS upload failed; check the Gateway connection and the local APK');
  } finally {
    request.destroy();
  }
}

export async function main(argv, io = process) {
  if (argv.length === 1 && ['-h', '--help'].includes(argv[0])) {
    io.stdout.write(HELP);
    return 0;
  }
  try {
    const args = parseArgs(argv);
    const url = uploadUrl(args['--origin']);
    const env = io.env ?? process.env;
    const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== KEY_ENV));
    const { apk, metadata } = await readApk(resolve(args['--apk']), args['--aapt'], childEnv);
    const key = uploadKey(env, childEnv, args['--key-file']);
    const receipt = await uploadApk(url, apk, metadata, key);
    io.stdout.write(`${receipt}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof UploadError ? error.message : 'unexpected upload error';
    io.stderr.write(`upload failed: ${message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
