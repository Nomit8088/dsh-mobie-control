import { encodePairingUri, PROTOCOL_VERSION } from '../../packages/mobile-protocol/src/index.ts';

/** Offline fixture only: never a bind address or a runtime validation bypass. */
export function pairingFixture({ hostId = 'h_render_0123456789', hostName = 'RENDER-HOST', expiresAt = Date.now() + 60_000 } = {}) {
  const qr = {
    v: PROTOCOL_VERSION,
    u: 'wss://100.100.100.5:3780/mobile/v2',
    h: hostId,
    hn: hostName,
    hk: Buffer.alloc(32, 1).toString('base64url'),
    fp: Buffer.alloc(32, 2).toString('base64url'),
    c: '482913',
    exp: expiresAt,
  };
  return {
    code: qr.c, expiresAt, pairingUri: encodePairingUri(qr), qr,
    wsUrl: qr.u, hostName, hostId, tlsFp: qr.fp,
    tailnetAddresses: ['100.100.100.5'], currentIp: '100.100.100.5',
  };
}
