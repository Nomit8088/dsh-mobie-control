import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fixtureBytes, fixtureCertificateSha256 } from './sdk-apk-bytes.mjs';

export function signedApkFixture(versionCode) {
  if (![900, 901, 9900].includes(versionCode)) throw new Error(`Unknown signed SDK APK fixture version code ${versionCode}`);
  return Buffer.from(fixtureBytes[versionCode], 'base64');
}

export function unsignedApkFixture() {
  return Buffer.from(fixtureBytes[9901], 'base64');
}

function isFile(path) {
  return !!path && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isFile();
}

export const sdkSetupHint = 'Set APK_TEST_JAVA_PATH and APK_TEST_APKSIGNER_JAR to the absolute JDK java and Android SDK apksigner.jar paths.';

export function findApkSignatureConfig() {
  const java = process.platform === 'win32' ? 'java.exe' : 'java';
  const javaPath = process.env.APK_TEST_JAVA_PATH ?? [
    process.env.JAVA_HOME && join(process.env.JAVA_HOME, 'bin', java),
    ...(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').map(path => join(path, java)),
  ].find(isFile);
  let apksignerJarPath = process.env.APK_TEST_APKSIGNER_JAR;
  if (!apksignerJarPath) {
    const roots = [process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME].filter(Boolean);
    for (const root of roots) {
      const tools = join(root, 'build-tools');
      let versions;
      try { versions = readdirSync(tools); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      apksignerJarPath = versions.map(version => join(tools, version, 'lib', 'apksigner.jar')).find(isFile);
      if (apksignerJarPath) break;
    }
  }
  if (process.env.APK_TEST_JAVA_PATH && !isFile(javaPath)) throw new Error(`Invalid APK_TEST_JAVA_PATH. ${sdkSetupHint}`);
  if (process.env.APK_TEST_APKSIGNER_JAR && !isFile(apksignerJarPath)) throw new Error(`Invalid APK_TEST_APKSIGNER_JAR. ${sdkSetupHint}`);
  if (!isFile(javaPath) || !isFile(apksignerJarPath)) return undefined;
  return { javaPath, apksignerJarPath, certificateSha256: fixtureCertificateSha256 };
}
