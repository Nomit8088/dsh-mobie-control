import { platformParseData } from './platform-data.ts';
import { isPlatformBase64url, platformExact, platformInteger } from './platform.ts';
import { platformCanonicalJson, type PlatformVerify } from './platform-sign.ts';
import { signBytes, type Ed25519Identity } from './sign.ts';
import { b64urlDecode, b64urlEncode, utf8 } from './util.ts';

export const RELEASE_MANIFEST_VERSION = 'dshmobile/release-manifest/v1' as const;
export interface ReleaseManifestBody {
  v: typeof RELEASE_MANIFEST_VERSION;
  product: 'bridge' | 'bot-runtime';
  version: string;
  target: string;
  reference: string;
  sha256: string;
  sizeBytes?: number;
  compatibility: { protocol: string; capabilities?: string[]; dsh?: string; minDatabaseVersion?: number };
  issuedAt: number;
  expiresAt: number;
}
export interface SignedReleaseManifest extends ReleaseManifestBody {
  sig: { alg: 'Ed25519'; sig: string };
}
export interface ReleaseManifestTrust {
  publicKey: string;
  verify: PlatformVerify;
  now: number;
  botRepositories?: readonly string[];
  dsh?: string;
}

const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const github = 'https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv';
const positive = (x: unknown) => platformInteger(x) && Number(x) > 0;
const token = (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(x);
const capabilities = (x: unknown) => Array.isArray(x) && x.length <= 32 && x.every(token) && new Set(x).size === x.length;

export function isBotReleaseRepository(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255) return false;
  const [host, ...path] = value.split('/');
  const [name, port, ...extra] = host!.split(':');
  return !extra.length && (port === undefined || (/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535))
    && (name!.includes('.') || name === 'localhost' || port !== undefined)
    && name!.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && path.length > 0 && path.every(part => /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(part));
}

function validReference(product: string, version: string, reference: string, sha256: string): boolean {
  if (typeof version !== 'string' || version.length > 64 || !versionPattern.test(version)
    || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)
    || typeof reference !== 'string' || reference.length > 300) return false;
  if (product === 'bridge') {
    const prefix = `${github}${version}/`;
    return reference === `@dsh-mobile/bridge@${version}` || (reference.startsWith(prefix)
      && /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:tgz|tar\.gz)$/.test(reference.slice(prefix.length)));
  }
  const repository = reference.split('@')[0];
  return product === 'bot-runtime' && isBotReleaseRepository(repository) && reference === `${repository}@sha256:${sha256}`;
}

export function isReleaseReferenceAllowed(product: string, version: string, reference: string, sha256: string,
  botRepositories?: readonly string[]): boolean {
  return validReference(product, version, reference, sha256) && (product === 'bridge'
    || (Array.isArray(botRepositories) && botRepositories.includes(reference.split('@')[0])));
}

function validBody(value: unknown, signed: boolean): boolean {
  if (!value || typeof value !== 'object') return false;
  const body = value as ReleaseManifestBody;
  const bridge = body.product === 'bridge';
  if (!platformExact(body, {
    v: x => x === RELEASE_MANIFEST_VERSION, product: x => x === 'bridge' || x === 'bot-runtime',
    version: x => typeof x === 'string', target: x => typeof x === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(x),
    reference: x => typeof x === 'string', sha256: x => typeof x === 'string',
    ...(bridge || Object.hasOwn(body, 'sizeBytes') ? { sizeBytes: positive } : {}),
    compatibility: c => bridge ? platformExact(c, {
      protocol: token, dsh: x => typeof x === 'string' && x.length <= 128 && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(x),
      ...(c && Object.hasOwn(c, 'capabilities') ? { capabilities } : {}),
    }) : platformExact(c, { protocol: token, capabilities, minDatabaseVersion: positive }),
    issuedAt: positive, expiresAt: positive,
    ...(signed ? { sig: (x: unknown) => platformExact(x, { alg: a => a === 'Ed25519', sig: s => isPlatformBase64url(s, 64) }) } : {}),
  })) return false;
  // Parsing checks syntax only. Verification always requires the caller's independent trust policy.
  return body.issuedAt < body.expiresAt && body.expiresAt <= 8_640_000_000_000_000
    && validReference(body.product, body.version, body.reference, body.sha256);
}

export function parseReleaseManifest(value: unknown): SignedReleaseManifest | null {
  return platformParseData(value, x => validBody(x, true));
}

export function releaseManifestContext(body: ReleaseManifestBody): Uint8Array {
  return utf8(`DSHMOBILE-RELEASE-MANIFEST-V1\n${platformCanonicalJson(body)}`);
}

export async function signReleaseManifest(identity: Ed25519Identity, input: ReleaseManifestBody): Promise<SignedReleaseManifest> {
  const body = platformParseData<ReleaseManifestBody>(input, x => validBody(x, false));
  if (!body) throw new TypeError('Invalid release manifest');
  const signature = await signBytes(identity.privateKey, releaseManifestContext(body));
  return { ...body, sig: { alg: 'Ed25519', sig: b64urlEncode(signature) } };
}

export function verifyReleaseManifest(value: unknown, trust: ReleaseManifestTrust): SignedReleaseManifest | null {
  const manifest = parseReleaseManifest(value);
  if (!manifest || !isPlatformBase64url(trust.publicKey, 32) || !platformInteger(trust.now)) return null;
  const { sig, ...body } = manifest;
  if (trust.now < body.issuedAt || trust.now >= body.expiresAt
    || (body.product === 'bridge' && body.compatibility.dsh !== trust.dsh)
    || !isReleaseReferenceAllowed(body.product, body.version, body.reference, body.sha256, trust.botRepositories)) return null;
  try {
    return trust.verify(b64urlDecode(trust.publicKey), releaseManifestContext(body), b64urlDecode(sig.sig)) === true ? manifest : null;
  } catch { return null; }
}
