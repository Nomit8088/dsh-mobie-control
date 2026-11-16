#!/usr/bin/env node
/**
 * Stress pairing concurrency against the real PairingManager + BridgeStore
 * (no DSH process needed). Committed counterpart of the ad-hoc reviewer script
 * so the race regression stays reproducible after clone.
 *
 *   node tools/bridge-probe/stress-pairing-race.mjs [--iterations 100]
 */
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeStore, newStoreData } from '../../packages/dsh-mobile-bridge/src/store.ts';
import { PairingManager, formatPairCode } from '../../packages/dsh-mobile-bridge/src/pairing.ts';
import {
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  pairClaimContext,
  signText,
} from '../../packages/mobile-protocol/src/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const DATA_DIR = path.join(ROOT, '.tmp', 'pairing-stress-data');
const argv = process.argv.slice(2);
const iterations = (() => {
  const index = argv.indexOf('--iterations');
  if (index < 0) return 100;
  const value = Number(argv[index + 1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 100;
})();

const HOST_ID = 'h_stress';

async function freshManager() {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
  const identity = await generateEd25519Identity();
  const store = new BridgeStore({ dataDir: DATA_DIR });
  await store.initialize(newStoreData({
    host: { hostId: HOST_ID, hostName: 'stress', publicKey: b64urlEncode(identity.publicKey), privateKey: b64urlEncode(identity.privateKey), createdAt: Date.now() },
    tls: { certPem: 'unused', keyPem: 'unused', spkiFingerprint: 'fp-stress', createdAt: Date.now(), hostName: 'stress' },
  }));
  const manager = new PairingManager(store, {
    hostId: HOST_ID,
    hostName: 'stress',
    hostIdentity: identity,
    tlsFp: 'fp-stress',
    dshVersion: '0.2.1-rc.2',
    platform: 'win32',
    bridgeVersion: '0.1.0',
  });
  return { store, manager };
}

async function claim(manager, issued, device) {
  const display = formatPairCode(issued.normalizedCode);
  const deviceId = await deriveDeviceId(device.publicKey);
  const sig = await signText(device.privateKey, pairClaimContext(display, HOST_ID, deviceId));
  return manager.claim({ code: display, device: { deviceId, pubKey: b64urlEncode(device.publicKey) }, claimProof: { alg: 'Ed25519', sig } }, '100.100.100.5');
}

let failures = 0;
const report = [];

for (const parallel of [2, 8]) {
  const { store, manager } = await freshManager();
  for (let round = 0; round < iterations; round += 1) {
    const device = await generateEd25519Identity();
    const issued = await manager.issue();
    const results = await Promise.allSettled(Array.from({ length: parallel }, () => claim(manager, issued, device)));
    const fulfilled = results.filter((entry) => entry.status === 'fulfilled');
    const bindings = Object.values(store.current.bindings);
    const bindingIds = new Set(fulfilled.map((entry) => entry.value.binding.bindingId));
    const certificates = new Set(fulfilled.map((entry) => entry.value.certificate.sig.sig));
    if (fulfilled.length !== parallel || bindingIds.size !== 1 || certificates.size !== 1 || bindings.length !== round + 1) {
      failures += 1;
      console.error('FAIL same-device parallel=' + parallel + ' round=' + round + ' fulfilled=' + fulfilled.length + ' bindings=' + bindings.length + ' uniqueIds=' + bindingIds.size);
      break;
    }
  }
  report.push({ case: 'same-device', parallel, iterations, failures });
}

{
  const { store, manager } = await freshManager();
  for (let round = 0; round < iterations; round += 1) {
    const [deviceA, deviceB] = await Promise.all([generateEd25519Identity(), generateEd25519Identity()]);
    const issued = await manager.issue();
    const results = await Promise.allSettled([claim(manager, issued, deviceA), claim(manager, issued, deviceB)]);
    const fulfilled = results.filter((entry) => entry.status === 'fulfilled');
    const bindings = Object.values(store.current.bindings);
    if (fulfilled.length !== 1 || bindings.length !== round + 1) {
      failures += 1;
      console.error('FAIL two-device round=' + round + ' fulfilled=' + fulfilled.length + ' bindings=' + bindings.length);
      break;
    }
  }
  report.push({ case: 'two-device', iterations, failures });
}

rmSync(DATA_DIR, { recursive: true, force: true });
console.log(JSON.stringify({ iterations, failures, report }, null, 2));
console.log(failures === 0 ? 'PAIRING STRESS PASS' : 'PAIRING STRESS FAIL');
process.exitCode = failures === 0 ? 0 : 1;
