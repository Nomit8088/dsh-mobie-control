import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { originCheck, parseCanonical } from './platform-http-wire.ts';
import { platformServices, startPlatform } from './platform-server.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, witnessOutsideDirectory } from './platform-store.ts';

export const platformCommands = ['platform-init', 'platform-start', 'platform-bootstrap', 'platform-recover',
  'platform-status', 'platform-audit', 'platform-publish-keyset'] as const;

export interface PlatformCliOptions {
  'data-dir'?: string; witness?: string; origin?: string; 'signing-key-file'?: string;
  'keyset-file'?: string; username?: string; 'display-name'?: string; port?: string; limit?: string;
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
  if (!values.origin || !originCheck(values.origin) || !values.witness) {
    throw new Error('platform write commands require --origin https://host.tailnet.ts.net and --witness <outside-authority-restore-path>');
  }
  const dataDir = resolve(values['data-dir']);
  const witnessPath = resolve(values.witness);
  if (!witnessOutsideDirectory(dataDir, witnessPath)) {
    throw new Error('platform witness must be stored outside the authority data directory');
  }
  const options = { dbPath, origin: values.origin, witnessPath };
  const keyFile = values['signing-key-file'];
  if (cmd === 'platform-start' || cmd === 'platform-init' || cmd === 'platform-publish-keyset') {
    if (!keyFile) throw new Error('platform signing requires --signing-key-file <Ed25519 PEM>');
  }
  if (cmd === 'platform-start') {
    const port = Number(values.port ?? 8444);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid port');
    const live = await startPlatform({ ...options, signingKey: readFileSync(resolve(keyFile!)), port });
    console.log(JSON.stringify({ host: '127.0.0.1', port: live.port, origin: options.origin }));
    const shutdown = () => { void live.close(); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }
  if ((cmd === 'platform-bootstrap' || cmd === 'platform-recover') && !values.username) throw new Error('--username required');
  if (cmd === 'platform-publish-keyset' && !values['keyset-file']) throw new Error('--keyset-file required');
  const signingKey = keyFile ? readFileSync(resolve(keyFile)) : null;
  const candidate = values['keyset-file'] ? parseCanonical(readFileSync(resolve(values['keyset-file']))) : null;
  const store = new PlatformStore({ ...options, initialize: cmd === 'platform-init' });
  try {
    if (cmd === 'platform-init' || cmd === 'platform-publish-keyset') {
      const signing = new PlatformSigning(store, signingKey!);
      const result = cmd === 'platform-init' ? signing.initialize() : signing.publish(candidate);
      console.log(JSON.stringify({ issuer: store.issuer, kid: signing.kid, version: result.payload.version }));
    } else {
      const { auth } = platformServices(store);
      const issue = cmd === 'platform-bootstrap' ? auth.bootstrap(values.username!, values['display-name']) : auth.localRecovery(values.username!);
      // Local one-time handoff. Keep stdout on a trusted terminal, out of daemon logs.
      console.log(JSON.stringify(issue));
    }
  } finally { store.close(); }
}
