import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isPlatformBase64url, parsePublicPlatformOrigin, PLATFORM_GITHUB_CONNECT_CALLBACK_PATH } from '@dsh-mobile/protocol';
import { GitHubConnector } from './github-connector.ts';
import type { GitHubConnectionOptions } from './platform-connections.ts';
import { overlayCloudFromEnv } from './platform-overlay-cloud.ts';
import { pushProviderFromEnv } from './platform-push-provider.ts';
import { webhookPushEnabledFromEnv } from './platform-webhook.ts';
import { DEFAULT_PLATFORM_TIMEOUTS, platformServices, startPlatform, type PlatformTimeoutOptions } from './platform-server.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, witnessOutsideDirectory } from './platform-store.ts';

export const platformCommands = ['platform-init', 'platform-start', 'platform-bootstrap', 'platform-recover',
  'platform-status', 'platform-audit', 'platform-trust-status', 'platform-trust-rotate', 'platform-trust-revoke',
  'platform-trust-root-rotate'] as const;
const signingCommands = new Set(['platform-start', 'platform-init', 'platform-trust-status', 'platform-trust-rotate',
  'platform-trust-revoke', 'platform-trust-root-rotate']);

const timeoutOptions = [
  { flag: 'headers-timeout-ms', env: 'CETUS_PLATFORM_HEADERS_TIMEOUT_MS', key: 'headersMs' },
  { flag: 'request-timeout-ms', env: 'CETUS_PLATFORM_REQUEST_TIMEOUT_MS', key: 'requestMs' },
  { flag: 'upload-timeout-ms', env: 'CETUS_PLATFORM_UPLOAD_TIMEOUT_MS', key: 'uploadMs' },
  { flag: 'download-timeout-ms', env: 'CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS', key: 'downloadMs' },
] as const satisfies readonly { flag: string; env: string; key: keyof PlatformTimeoutOptions }[];

type TimeoutFlag = (typeof timeoutOptions)[number]['flag'];
type TimeoutValues = Partial<Record<TimeoutFlag, string>>;

export const platformTimeoutCliOptions = Object.fromEntries(timeoutOptions.map(({ flag }) => [flag, { type: 'string' as const }]));

export const platformTimeoutHelp = timeoutOptions.map(({ flag, env, key }) =>
  `    --${flag} <ms>  ${env} (default ${DEFAULT_PLATFORM_TIMEOUTS[key]} ms)`).join('\n');

export function platformTimeoutValuesFromEnv(env: NodeJS.ProcessEnv): TimeoutValues {
  const values: TimeoutValues = {};
  for (const option of timeoutOptions) values[option.flag] = env[option.env];
  return values;
}

function parseTimeouts(values: TimeoutValues): PlatformTimeoutOptions {
  const timeouts: PlatformTimeoutOptions = {};
  for (const { flag, env, key } of timeoutOptions) {
    const value = values[flag];
    if (value === undefined) continue;
    const ms = Number(value);
    if (!Number.isSafeInteger(ms) || ms <= 0) {
      throw new Error(`invalid --${flag} (expected positive integer milliseconds), deployment environment variable ${env}`);
    }
    timeouts[key] = ms;
  }
  return timeouts;
}

export interface PlatformCliOptions extends TimeoutValues {
  'data-dir'?: string; witness?: string; origin?: string; 'signing-key-file'?: string;
  'new-signing-key-file'?: string; domain?: string; kid?: string; reason?: string; username?: string; 'display-name'?: string; port?: string; limit?: string;
  'update-public-key'?: string; 'distribution-port'?: string; 'distribution-host'?: string;
  'distribution-cert-file'?: string; 'distribution-key-file'?: string;
  'apk-java-path'?: string; 'apk-apksigner-jar'?: string; 'apk-certificate-sha256'?: string;
}

function githubConnectionFromEnv(origin: string): GitHubConnectionOptions | undefined {
  const { CETUS_GITHUB_APP_CLIENT_ID: clientId, CETUS_GITHUB_APP_CLIENT_SECRET_FILE: secretFile,
    CETUS_CONNECTOR_ENCRYPTION_KEY_FILE: encryptionFile, CETUS_GITHUB_APP_SLUG: appSlug } = process.env;
  if (clientId === undefined && secretFile === undefined && encryptionFile === undefined && appSlug === undefined) return undefined;
  if (!clientId || !secretFile || !encryptionFile) throw new Error('GitHub connector requires a client ID, client secret file and encryption key file');
  const key = readFileSync(resolve(encryptionFile), 'utf8').trim();
  if (!isPlatformBase64url(key, 32)) throw new Error('connector encryption key file must contain 32 base64url bytes');
  return { encryptionKey: Buffer.from(key, 'base64url'), appSlug, provider: new GitHubConnector({ clientId,
    clientSecret: readFileSync(resolve(secretFile), 'utf8').trim(), redirectUri: origin + PLATFORM_GITHUB_CONNECT_CALLBACK_PATH }) };
}

export async function runPlatformCommand(cmd: string, values: PlatformCliOptions): Promise<void> {
  if (!values['data-dir']) throw new Error('platform commands require an explicit --data-dir');
  const dbPath = resolve(values['data-dir'], 'platform.sqlite');
  if (cmd === 'platform-status' || cmd === 'platform-audit') {
    const limit = Number(values.limit ?? 50);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid audit limit');
    const status = PlatformStore.inspect(dbPath, cmd === 'platform-audit' ? limit : 0);
    console.log(JSON.stringify(cmd === 'platform-audit' ? status.audit : status, null, 2));
    return;
  }
  const origin = parsePublicPlatformOrigin(values.origin);
  if (!origin || !values.witness) {
    throw new Error('platform write commands require --origin https://platform.example.com and --witness <outside-authority-restore-path>');
  }
  const dataDir = resolve(values['data-dir']);
  const witnessPath = resolve(values.witness);
  if (!witnessOutsideDirectory(dataDir, witnessPath)) {
    throw new Error('platform witness must be stored outside the authority data directory');
  }
  const options = { dbPath, origin, witnessPath };
  const keyFile = values['signing-key-file'];
  if (signingCommands.has(cmd) && !keyFile) throw new Error('platform signing requires --signing-key-file <Ed25519 root PEM>');
  if (cmd === 'platform-start') {
    const port = Number(values.port ?? 8444);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid port');
    const [publicPort, host, cert, key] = [values['distribution-port'], values['distribution-host'],
      values['distribution-cert-file'], values['distribution-key-file']];
    const distributionPort = Number(publicPort);
    const hasTlsOptions = [publicPort, host, cert, key].some(value => value !== undefined);
    if (hasTlsOptions && (publicPort === undefined || !Number.isInteger(distributionPort)
      || distributionPort < 0 || distributionPort > 65535 || !cert || !key)) {
      throw new Error('distribution TLS requires a valid --distribution-port and explicit certificate and key files');
    }
    const https = cert && key ? { port: distributionPort, host: host ?? '127.0.0.1',
      tls: { cert: readFileSync(resolve(cert)), key: readFileSync(resolve(key)) } } : undefined;
    const [javaPath, apksignerJarPath, certificateSha256] = [values['apk-java-path'],
      values['apk-apksigner-jar'], values['apk-certificate-sha256']];
    if ([javaPath, apksignerJarPath, certificateSha256].some(value => value !== undefined)
      && (!javaPath || !apksignerJarPath || !certificateSha256)) {
      throw new Error('App APK admission requires --apk-java-path, --apk-apksigner-jar and --apk-certificate-sha256 together');
    }
    const apkSignature = javaPath && apksignerJarPath && certificateSha256 ? { javaPath, apksignerJarPath, certificateSha256 } : undefined;
    const timeouts = parseTimeouts(values);
    const uploadKeyFile = process.env.CETUS_APK_UPLOAD_KEY_FILE;
    const apkUploadKey = uploadKeyFile === undefined ? undefined : readFileSync(uploadKeyFile, 'utf8').trim();
    const live = await startPlatform({ ...options, overlayCloud: overlayCloudFromEnv(), pushProvider: pushProviderFromEnv(),
      webhookPush: { enabled: webhookPushEnabledFromEnv() }, githubConnection: githubConnectionFromEnv(origin),
      signingKey: readFileSync(resolve(keyFile!)), port, timeouts,
      distribution: { root: resolve(dataDir, 'release-catalog'), updatePublicKey: values['update-public-key'], https, apkSignature, apkUploadKey } });
    console.log(JSON.stringify({ host: '127.0.0.1', port: live.port, origin: options.origin, distributionPort: live.distributionPort, timeouts: live.timeouts }));
    const shutdown = () => { void live.close(); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }
  if ((cmd === 'platform-bootstrap' || cmd === 'platform-recover') && !values.username) throw new Error('--username required');
  if (cmd === 'platform-trust-rotate' && values.domain !== 'dsh' && values.domain !== 'bot') throw new Error('--domain dsh|bot required');
  if (cmd === 'platform-trust-revoke' && (!values.kid || !values.reason)) throw new Error('--kid and --reason required');
  if (cmd === 'platform-trust-root-rotate' && !values['new-signing-key-file']) throw new Error('--new-signing-key-file required');
  const signingKey = keyFile ? readFileSync(resolve(keyFile)) : null;
  const store = new PlatformStore({ ...options, initialize: cmd === 'platform-init' });
  try {
    if (signingCommands.has(cmd)) {
      const signing = new PlatformSigning(store, signingKey!);
      const actor = 'local:operator';
      // Trust output only carries public identities and times; never key material.
      if (cmd === 'platform-init') {
        const bundle = signing.initialize();
        console.log(JSON.stringify({ issuer: store.issuer, root: signing.kid, keysetVersion: bundle.keyset.payload.version }));
      } else if (cmd === 'platform-trust-status') {
        console.log(JSON.stringify(signing.trust.run(actor).status, null, 2));
      } else if (cmd === 'platform-trust-rotate') {
        console.log(JSON.stringify(signing.trust.rotateNow(values.domain as 'dsh' | 'bot', actor).status, null, 2));
      } else if (cmd === 'platform-trust-revoke') {
        console.log(JSON.stringify(signing.trust.revoke(values.kid!, values.reason!, actor).status, null, 2));
      } else {
        // Stop the running service first; restart it with --signing-key-file pointing at the new root.
        const root = signing.trust.rotateRoot(readFileSync(resolve(values['new-signing-key-file']!)), actor);
        console.log(JSON.stringify({ issuer: store.issuer, root: root.kid }));
      }
    } else {
      const { auth } = platformServices(store);
      const issue = cmd === 'platform-bootstrap' ? auth.bootstrap(values.username!, values['display-name']) : auth.localRecovery(values.username!);
      // Local one-time handoff. Keep stdout on a trusted terminal, out of daemon logs.
      console.log(JSON.stringify(issue));
    }
  } finally { store.close(); }
}
