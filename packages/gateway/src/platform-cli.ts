import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePublicPlatformOrigin } from '@dsh-mobile/protocol';
import { overlayCloudFromEnv } from './platform-overlay-cloud.ts';
import { pushProviderFromEnv } from './platform-push-provider.ts';
import { webhookPushEnabledFromEnv } from './platform-webhook.ts';
import { parseCanonical } from './platform-http-wire.ts';
import { platformServices, startPlatform } from './platform-server.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, witnessOutsideDirectory } from './platform-store.ts';

export const platformCommands = ['platform-init', 'platform-start', 'platform-bootstrap', 'platform-recover',
  'platform-status', 'platform-audit', 'platform-publish-keyset',
  'platform-bot-init-keyset', 'platform-bot-publish-keyset'] as const;

export interface PlatformCliOptions {
  'data-dir'?: string; witness?: string; origin?: string; 'signing-key-file'?: string;
  'keyset-file'?: string; username?: string; 'display-name'?: string; port?: string; limit?: string;
  'update-public-key'?: string; 'distribution-port'?: string; 'distribution-host'?: string;
  'distribution-cert-file'?: string; 'distribution-key-file'?: string;
  'apk-java-path'?: string; 'apk-apksigner-jar'?: string; 'apk-certificate-sha256'?: string;
  'headers-timeout-ms'?: string; 'request-timeout-ms'?: string; 'upload-timeout-ms'?: string; 'download-timeout-ms'?: string;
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
  if (cmd === 'platform-start' || cmd === 'platform-init' || cmd === 'platform-publish-keyset'
    || cmd === 'platform-bot-init-keyset' || cmd === 'platform-bot-publish-keyset') {
    if (!keyFile) throw new Error('platform signing requires --signing-key-file <Ed25519 PEM>');
  }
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
    const timeoutMs = (label: string, value: string | undefined): number | undefined => {
      if (value === undefined) return undefined;
      const ms = Number(value);
      if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error(`invalid --${label} (expected positive integer milliseconds)`);
      return ms;
    };
    const timeouts = {
      headersMs: timeoutMs('headers-timeout-ms', values['headers-timeout-ms']),
      requestMs: timeoutMs('request-timeout-ms', values['request-timeout-ms']),
      uploadMs: timeoutMs('upload-timeout-ms', values['upload-timeout-ms']),
      downloadMs: timeoutMs('download-timeout-ms', values['download-timeout-ms']),
    };
    const uploadKeyFile = process.env.CETUS_APK_UPLOAD_KEY_FILE;
    const apkUploadKey = uploadKeyFile === undefined ? undefined : readFileSync(uploadKeyFile, 'utf8').trim();
    const live = await startPlatform({ ...options, overlayCloud: overlayCloudFromEnv(), pushProvider: pushProviderFromEnv(),
      webhookPush: { enabled: webhookPushEnabledFromEnv() },
      signingKey: readFileSync(resolve(keyFile!)), port, timeouts,
      distribution: { root: resolve(dataDir, 'release-catalog'), updatePublicKey: values['update-public-key'], https, apkSignature, apkUploadKey } });
    console.log(JSON.stringify({ host: '127.0.0.1', port: live.port, origin: options.origin, distributionPort: live.distributionPort, timeouts: live.timeouts }));
    const shutdown = () => { void live.close(); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }
  if ((cmd === 'platform-bootstrap' || cmd === 'platform-recover') && !values.username) throw new Error('--username required');
  if ((cmd === 'platform-publish-keyset' || cmd === 'platform-bot-publish-keyset') && !values['keyset-file']) throw new Error('--keyset-file required');
  const signingKey = keyFile ? readFileSync(resolve(keyFile)) : null;
  const candidate = values['keyset-file'] ? parseCanonical(readFileSync(resolve(values['keyset-file']))) : null;
  const store = new PlatformStore({ ...options, initialize: cmd === 'platform-init' });
  try {
    if (cmd === 'platform-init') {
      const signing = new PlatformSigning(store, signingKey!);
      const result = store.transaction(() => {
        const fresh = store.db.prepare('SELECT 1 FROM platform_trust LIMIT 1').get() === undefined;
        const primary = signing.initialize();
        if (fresh) signing.initializeBotKeyset({ recordAudit: false });
        return primary;
      });
      console.log(JSON.stringify({ issuer: store.issuer, kid: signing.kid, version: result.payload.version }));
    } else if (cmd === 'platform-publish-keyset') {
      const signing = new PlatformSigning(store, signingKey!);
      const result = signing.publish(candidate);
      console.log(JSON.stringify({ issuer: store.issuer, kid: signing.kid, version: result.payload.version }));
    } else if (cmd === 'platform-bot-init-keyset' || cmd === 'platform-bot-publish-keyset') {
      const signing = new PlatformSigning(store, signingKey!);
      const result = cmd === 'platform-bot-init-keyset' ? signing.initializeBotKeyset() : signing.publishBotKeyset(candidate);
      console.log(JSON.stringify({ issuer: store.issuer, kid: signing.kid, version: result.payload.version }));
    } else {
      const { auth } = platformServices(store);
      const issue = cmd === 'platform-bootstrap' ? auth.bootstrap(values.username!, values['display-name']) : auth.localRecovery(values.username!);
      // Local one-time handoff. Keep stdout on a trusted terminal, out of daemon logs.
      console.log(JSON.stringify(issue));
    }
  } finally { store.close(); }
}
