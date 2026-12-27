import { APK_UPDATE_FIELD_ORDER, BRIDGE_RELEASE_DSH, isReleaseReferenceAllowed, parseReleaseManifest, type SignedApkUpdateManifest, type SignedReleaseManifest } from '@dsh-mobile/protocol';
import { isArtifactName, MAX_ARTIFACT_BYTES } from './updates.ts';

export const RELEASE_PRODUCTS = ['app', 'bridge', 'bot-runtime', 'gateway'] as const;
export const APK_PREFIX = '/v1/updates/apk/';
export const MAX_MANIFEST_BYTES = 64 * 1024;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const TARGET = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const MANIFEST_FIELDS = new Set<string>([...APK_UPDATE_FIELD_ORDER, 'sig']);

export class PlatformReleaseError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function requireRelease(test: unknown, code: string, status = 400): asserts test {
  if (!test) throw new PlatformReleaseError(code, status);
}

export type ReleaseProduct = typeof RELEASE_PRODUCTS[number];
export type ReleaseUploadKind = 'apk' | 'manifest';
export type ReleaseAuthorize = () => void;
export type ReleaseArtifact = {
  target: string;
  kind: ReleaseUploadKind | 'package' | 'image';
  reference: string;
  sha256: string;
  sizeBytes?: number;
  manifest?: SignedReleaseManifest;
};
export type ReleaseCompatibility = { protocol: string; capabilities?: string[]; dsh?: string; minDatabaseVersion?: number };
export type ReleaseDraftInput = {
  product: ReleaseProduct;
  version: string;
  versionCode?: number;
  compatibility: ReleaseCompatibility;
  upgradeInstructions?: string;
  artifacts?: ReleaseArtifact[];
};
export type PlatformRelease = Omit<ReleaseDraftInput, 'artifacts' | 'versionCode' | 'upgradeInstructions'> & {
  releaseId: string;
  versionCode: number | null;
  upgradeInstructions: string | null;
  artifacts: ReleaseArtifact[];
  status: 'draft' | 'published' | 'withdrawn';
  revision: number;
  createdBy: string;
  createdAt: number;
  validatedAt: number | null;
  expiresAt: number | null;
  publishedAt: number | null;
  withdrawnAt: number | null;
  apkArchived?: boolean;
};
export type ReleaseOperationInput = {
  operationId: string;
  releaseId: string;
  action: 'publish' | 'withdraw';
  expectedRevision: number;
  expectedFeedRevision: number;
};
export type ReleaseOperationPhase = 'prepared' | 'materialized' | 'activated' | 'reconciled' | 'failed' | 'unknown';
export type ReleaseOperation = ReleaseOperationInput & {
  product: ReleaseProduct;
  phase: ReleaseOperationPhase;
  previousFeedDigest: string | null;
  targetFeedDigest: string;
  actor: string;
  createdAt: number;
  finishedAt: number | null;
  error: string | null;
};
export type ReleaseFeed = {
  product: ReleaseProduct;
  revision: number;
  releaseId: string | null;
  digest: string | null;
  frozen: boolean;
};

function object(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function text(input: unknown, max: number): input is string {
  return typeof input === 'string' && input.length <= max && input.trim().length > 0
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input);
}

function integer(input: unknown, min: number): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= min;
}

export function releaseIdIsValid(id: unknown): id is string {
  return typeof id === 'string' && IDENTIFIER.test(id);
}

export function compareVersion(installed: string, available: string): number | null {
  const pattern = /^(\d+)\.(\d+)\.(\d+)$/;
  const a = pattern.exec(installed);
  const b = pattern.exec(available);
  if (!a || !b) return null;
  for (const i of [1, 2, 3]) {
    const difference = BigInt(b[i]!) - BigInt(a[i]!);
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}

export function parseOperation(input: unknown): ReleaseOperationInput {
  requireRelease(object(input) && Object.keys(input).every(key => ['operationId', 'releaseId', 'action', 'expectedRevision', 'expectedFeedRevision'].includes(key))
    && releaseIdIsValid(input.operationId) && releaseIdIsValid(input.releaseId)
    && (input.action === 'publish' || input.action === 'withdraw')
    && integer(input.expectedRevision, 1) && integer(input.expectedFeedRevision, 0), 'release/invalid-operation');
  return { operationId: input.operationId, releaseId: input.releaseId, action: input.action,
    expectedRevision: input.expectedRevision, expectedFeedRevision: input.expectedFeedRevision };
}

export function parseRegistration(product: ReleaseProduct, version: string, input: unknown, botRepositories?: readonly string[]): ReleaseArtifact {
  requireRelease(object(input) && Object.keys(input).every(key => ['target', 'kind', 'reference', 'sha256', 'sizeBytes', 'manifest'].includes(key))
    && typeof input.target === 'string' && TARGET.test(input.target) && text(input.reference, 300), 'release/invalid-artifact');
  const { kind, reference, target, sha256, sizeBytes } = input;
  if (product === 'bridge' || product === 'bot-runtime') {
    requireRelease((kind === 'package' && product === 'bridge' || kind === 'image' && product === 'bot-runtime')
      && typeof sha256 === 'string' && isReleaseReferenceAllowed(product, version, reference, sha256, botRepositories)
      && (product === 'bot-runtime' && sizeBytes === undefined || integer(sizeBytes, 1)), 'release/invalid-artifact');
    const manifest = parseReleaseManifest(input.manifest);
    requireRelease(manifest, 'release/offline-manifest-required');
    return { target, kind, reference, sha256, ...(sizeBytes === undefined ? {} : { sizeBytes }), manifest };
  }
  const image = /^ghcr\.io\/nomit8088\/(?:dsh-gateway|dsh-mobie-control\/gateway)@sha256:([0-9a-f]{64})$/.exec(reference);
  requireRelease(product === 'gateway' && !Object.hasOwn(input, 'manifest') && kind === 'image' && image && (sha256 === undefined || sha256 === image[1])
    && (sizeBytes === undefined || integer(sizeBytes, 1)), 'release/invalid-artifact');
  return { target, kind, reference, sha256: image[1], ...(sizeBytes === undefined ? {} : { sizeBytes }) };
}

export function parseDraft(input: unknown, botRepositories?: readonly string[]): Omit<ReleaseDraftInput, 'artifacts'> & { artifacts: ReleaseArtifact[] } {
  requireRelease(object(input) && Object.keys(input).every(key => ['product', 'version', 'versionCode', 'compatibility', 'upgradeInstructions', 'artifacts'].includes(key))
    && (input.product === 'app' || input.product === 'bridge' || input.product === 'bot-runtime' || input.product === 'gateway')
    && text(input.version, 64) && VERSION.test(input.version), 'release/invalid-draft');
  const { compatibility, product, version, versionCode, upgradeInstructions } = input;
  requireRelease(object(compatibility) && Object.keys(compatibility).every(key => ['protocol', 'capabilities', 'dsh', 'minDatabaseVersion'].includes(key))
    && (product === 'bot-runtime' ? integer(compatibility.minDatabaseVersion, 1) && Array.isArray(compatibility.capabilities)
      && compatibility.dsh === undefined : compatibility.minDatabaseVersion === undefined)
    && text(compatibility.protocol, 128)
    && (compatibility.dsh === undefined || text(compatibility.dsh, 256))
    && (product !== 'bridge' || compatibility.dsh === BRIDGE_RELEASE_DSH)
    && (compatibility.capabilities === undefined || (Array.isArray(compatibility.capabilities) && compatibility.capabilities.length <= 32
      && compatibility.capabilities.every(capability => text(capability, 100)))), 'release/compatibility-required');
  requireRelease(product === 'app' ? integer(versionCode, 1) && versionCode <= 2_100_000_000 : versionCode === undefined,
    'release/invalid-version-code');
  requireRelease(product === 'app' ? upgradeInstructions === undefined || text(upgradeInstructions, 4000) : text(upgradeInstructions, 4000),
    'release/upgrade-instructions-required');
  const rawArtifacts = input.artifacts ?? [];
  requireRelease(Array.isArray(rawArtifacts) && rawArtifacts.length <= 32 && (product !== 'app' || rawArtifacts.length === 0),
    'release/invalid-artifact');
  const artifacts = rawArtifacts.map(artifact => parseRegistration(product, version, artifact, botRepositories));
  requireRelease(new Set(artifacts.map(artifact => artifact.target)).size === artifacts.length, 'release/target-exists', 409);
  return { product, version, versionCode: versionCode as number | undefined, upgradeInstructions: upgradeInstructions as string | undefined,
    compatibility: { protocol: compatibility.protocol,
      ...(product === 'bot-runtime' ? { minDatabaseVersion: compatibility.minDatabaseVersion as number } : {}),
      ...(compatibility.capabilities === undefined ? {} : { capabilities: [...compatibility.capabilities] }),
      ...(compatibility.dsh === undefined ? {} : { dsh: compatibility.dsh }) }, artifacts };
}

export function manifestFromBytes(bytes: Buffer): SignedApkUpdateManifest {
  let body: unknown;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); }
  catch { throw new PlatformReleaseError('release/manifest-invalid', 400); }
  requireRelease(object(body) && Object.keys(body).every(key => MANIFEST_FIELDS.has(key)) && object(body.sig)
    && Object.keys(body.sig).every(key => key === 'alg' || key === 'sig')
    && typeof body.fileUrl === 'string' && body.fileUrl.startsWith(APK_PREFIX) && isArtifactName(body.fileUrl.slice(APK_PREFIX.length))
    && integer(body.sizeBytes, 1) && body.sizeBytes <= MAX_ARTIFACT_BYTES, 'release/manifest-invalid');
  return body as unknown as SignedApkUpdateManifest;
}
