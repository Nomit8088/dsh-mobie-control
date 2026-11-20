// Common service and local initialization entry for systemd and Compose.
import { parseArgs } from 'node:util';
import { runPlatformCommand } from '../packages/gateway/lib/platform-cli.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { username: { type: 'string' }, 'display-name': { type: 'string' } },
});
const [command = 'start'] = positionals;
if (positionals.length > 1 || !['init', 'bootstrap', 'recover', 'start', 'status', 'audit'].includes(command)) {
  throw new Error('expected init, bootstrap, recover, start, status or audit');
}
const env = process.env;
process.umask(0o077);
await runPlatformCommand(`platform-${command}`, {
  'data-dir': env.CETUS_PLATFORM_DATA_DIR,
  witness: env.CETUS_PLATFORM_WITNESS,
  origin: env.CETUS_PLATFORM_ORIGIN,
  'signing-key-file': ['init', 'start'].includes(command) ? env.CETUS_PLATFORM_SIGNING_KEY_FILE : undefined,
  port: env.CETUS_PLATFORM_PORT,
  'apk-java-path': env.CETUS_APK_JAVA_PATH,
  'apk-apksigner-jar': env.CETUS_APK_APKSIGNER_JAR,
  'apk-certificate-sha256': env.CETUS_APK_CERTIFICATE_SHA256,
  'update-public-key': env.CETUS_UPDATE_PUBLIC_KEY,
  'distribution-port': env.CETUS_DISTRIBUTION_PORT,
  'distribution-host': env.CETUS_DISTRIBUTION_HOST,
  'distribution-cert-file': env.CETUS_DISTRIBUTION_CERT_FILE,
  'distribution-key-file': env.CETUS_DISTRIBUTION_KEY_FILE,
  'request-timeout-ms': env.CETUS_PLATFORM_REQUEST_TIMEOUT_MS,
  'upload-timeout-ms': env.CETUS_PLATFORM_UPLOAD_TIMEOUT_MS,
  'download-timeout-ms': env.CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS,
  ...values,
});
