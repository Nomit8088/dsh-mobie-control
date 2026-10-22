/**
 * APK update contract (docs/protocol.md §15).
 *
 * The app talks to this interface only; the Android implementation lives in
 * `src/native/index.ts` and unit tests inject a fake. Keeping it a contract means
 * the *decision* logic (verify manifest → is it newer → what to tell the user) is
 * pure and testable, while only the three genuinely native actions (read build
 * info, stream the file, launch the installer) are platform code.
 */
import type { PinnedHttpResponse } from "./transport.ts";

/** Installed build identity, read from Android's PackageManager. */
export interface AppBuildInfo {
  packageName: string;
  /** Android versionCode — the only value compared against the manifest. */
  versionCode: number;
  /** Display-only semver string. */
  versionName: string;
}

/** A download that already passed the native SHA-256 + size checks. */
export interface DownloadedApk {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface ApkUpdateBridge {
  /** Read the installed build's identity. */
  getBuildInfo(): Promise<AppBuildInfo>;
  /**
   * Fetch a small JSON document over the SAME pinned TLS connection the app uses
   * for the gateway (the manifest is a few hundred bytes, so it can ride the
   * normal request path rather than the streaming one).
   */
  requestManifest(url: string, expectedSpkiB64: string): Promise<PinnedHttpResponse>;
  /**
   * Stream the APK to app cache and verify it against the manifest's sha256/size.
   * Must reject rather than return an unverified file.
   */
  downloadApk(input: {
    url: string;
    expectedSpkiB64: string;
    expectedSha256: string;
    expectedSizeBytes: number;
    fileName: string;
  }): Promise<DownloadedApk>;
  /** Hand the verified file to the system installer (the user still confirms). */
  installApk(path: string): Promise<void>;
  /** Delete leftovers before a new attempt. */
  clearDownloads(): Promise<void>;
}

/** Injectable Ed25519 verify (the native module's `verifyText` in production). */
export type UpdateVerifier = (
  publicKeyB64url: string,
  context: string,
  signatureB64url: string,
) => Promise<boolean>;
