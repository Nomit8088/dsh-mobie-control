import { readFileSync } from 'node:fs';
import { isPlatformBase64url } from '../../packages/mobile-protocol/lib/platform.js';

export const DEFAULT_CONNECTOR_KEY = 'connector-master.key';
export const CONNECTOR_KEY_VARS = ['BOT_CONNECTOR_ENCRYPTION_KEY_FILE', 'BOT_GOOGLE_ENCRYPTION_KEY_FILE'];

// The legacy Google file is also the general fallback unless both are configured.
export function connectorKeyFiles(env) {
  return CONNECTOR_KEY_VARS.filter(name => env[name]).map(name => ({ name, path: env[name] }));
}

export function readConnectorKey(path) {
  const encoded = readFileSync(path, 'utf8').trim();
  if (!isPlatformBase64url(encoded, 32)) throw new Error('Expected a base64url-encoded 32-byte connector key');
  return Buffer.from(encoded, 'base64url');
}
