import { createPublicKey, verify } from 'node:crypto';
import { isPlatformBase64url, platformCanonicalJson } from '@dsh-mobile/protocol';

const capabilities = new WeakMap<PlatformControlTestCapability, ReadonlyMap<string, string>>();
const ed25519Spki = Buffer.from('302a300506032b6570032100', 'hex');
const hostPattern = /^h_[0-9a-f]{32}$/;

declare const fixtureBrand: unique symbol;
export interface PlatformControlTestCapability { readonly [fixtureBrand]: true }
export interface PlatformControlFixturePin { hostId: string; publicKey: string }
export interface PlatformControlFixtureEvidence extends PlatformControlFixturePin { signature: string }

export function platformControlFixtureBytes(pin: PlatformControlFixturePin): Uint8Array {
  return Buffer.from(platformCanonicalJson({ schemaVersion: 1, purpose: 'gateway-phase-b-fixture-only',
    hostId: pin.hostId, publicKey: pin.publicKey }));
}

/** Only import this factory from in-process test setup. Pins and evidence are local inputs. */
export function verifyPlatformControlFixtures(pins: readonly PlatformControlFixturePin[],
  evidence: readonly PlatformControlFixtureEvidence[]): PlatformControlTestCapability {
  const verified = new Map<string, string>();
  for (const pin of pins) {
    if (!hostPattern.test(pin.hostId) || !isPlatformBase64url(pin.publicKey, 32) || verified.has(pin.hostId)) {
      throw new TypeError('Invalid control fixture pin');
    }
    const statement = evidence.filter(item => item.hostId === pin.hostId && item.publicKey === pin.publicKey);
    const key = createPublicKey({ key: Buffer.concat([ed25519Spki, Buffer.from(pin.publicKey, 'base64url')]),
      format: 'der', type: 'spki' });
    if (statement.length !== 1 || !isPlatformBase64url(statement[0]?.signature, 64)
      || !verify(null, platformControlFixtureBytes(pin), key, Buffer.from(statement[0].signature, 'base64url'))) {
      throw new TypeError('Invalid control fixture evidence');
    }
    verified.set(pin.hostId, pin.publicKey);
  }
  const capability = Object.freeze({}) as PlatformControlTestCapability;
  capabilities.set(capability, verified);
  return capability;
}

export function isVerifiedControlFixture(capability: PlatformControlTestCapability | undefined,
  hostId: string, publicKey: string): boolean {
  return capability !== undefined && capabilities.get(capability)?.get(hostId) === publicKey;
}
