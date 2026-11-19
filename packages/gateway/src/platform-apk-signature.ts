import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { PlatformReleaseError, requireRelease } from './platform-release-contract.ts';

export type ApkSignatureConfig = {
  javaPath: string;
  apksignerJarPath: string;
  certificateSha256: string;
};

export type ApkSignatureVerifier = (apkPath: string) => Promise<readonly string[]>;

const run = promisify(execFile);
const CERTIFICATE = /^[0-9a-f]{64}$/i;

export function configureApkSignature(config: ApkSignatureConfig, verify?: ApkSignatureVerifier) {
  const { javaPath, apksignerJarPath, certificateSha256 } = config;
  requireRelease(isAbsolute(javaPath) && isAbsolute(apksignerJarPath) && CERTIFICATE.test(certificateSha256),
    'release/apk-verifier-config-invalid', 503);
  const expected = certificateSha256.toLowerCase();
  const inspect = verify ?? sdkVerifier(javaPath, apksignerJarPath);
  return {
    certificateSha256: expected,
    async verify(apkPath: string): Promise<void> {
      const signers = await inspect(apkPath);
      requireRelease(signers.length === 1 && signers[0]?.toLowerCase() === expected, 'release/apk-signer-mismatch');
    },
  };
}

function sdkVerifier(javaPath: string, apksignerJarPath: string): ApkSignatureVerifier {
  const invoke = async (args: string[]) => {
    try {
      const { stdout } = await run(javaPath, ['-Xmx512m', '-jar', apksignerJarPath, ...args], {
        encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true,
      });
      return { stdout, error: '' };
    } catch (error) {
      const failure = error as { code?: unknown; stderr?: string };
      if (failure.code === 1 && typeof failure.stderr === 'string') return { stdout: '', error: failure.stderr };
      throw new PlatformReleaseError('release/apk-verifier-unavailable', 503);
    }
  };
  return async apkPath => {
    const verification = await invoke(['verify', '--verbose', '--print-certs', '--Werr', '--in', apkPath]);
    requireRelease(!verification.error || /^DOES NOT VERIFY\r?$/m.test(verification.error), 'release/apk-verifier-unavailable', 503);
    requireRelease(!verification.error, 'release/apk-signature-invalid');
    const lines = verification.stdout.split(/\r?\n/);
    requireRelease(lines[0] === 'Verifies', 'release/apk-verifier-unavailable', 503);
    const counts = lines.filter(line => line.startsWith('Number of signers:'));
    requireRelease(counts.length === 1, 'release/apk-verifier-unavailable', 503);
    requireRelease(counts[0] === 'Number of signers: 1', 'release/apk-signer-mismatch');
    // Require a verifier that understands v3.1, which can select a different
    // certificate by Android SDK version. v3 can also include a signing lineage.
    const v31 = lines.find(line => /^Verified using v3\.1 scheme \(APK Signature Scheme v3\.1\): (true|false)$/.test(line));
    requireRelease(v31, 'release/apk-verifier-unavailable', 503);
    requireRelease(v31.endsWith(': false'), 'release/apk-signer-mismatch');
    if (lines.includes('Verified using v3 scheme (APK Signature Scheme v3): true')) {
      const lineage = await invoke(['lineage', '--in', apkPath, '--print-certs']);
      requireRelease(lineage.error, 'release/apk-signer-mismatch');
      requireRelease(lineage.error.split(/\r?\n/).includes('The provided APK does not contain a valid lineage.'),
        'release/apk-verifier-unavailable', 503);
    }
    const digests = lines.flatMap(line => /^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/i.exec(line)?.slice(1) ?? []);
    requireRelease(digests.length === 1, 'release/apk-verifier-unavailable', 503);
    return digests;
  };
}
