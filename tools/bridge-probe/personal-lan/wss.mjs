import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { PERSONAL_PATH } from '../../../packages/mobile-protocol/lib/index.js';

// Node validates the temporary self-signed test CA and the QR's SPKI pin before the first frame.
export function transport(host, port, ca, pin, kind = 'workbench') {
  assert.ok(kind === 'workbench' || kind === 'bot');
  const origin = `wss://${host}:${port}`;
  return {
    endpoint: origin + PERSONAL_PATH.pair,
    async attach(flow, wire) {
      const path = flow === 'pair' ? PERSONAL_PATH.pair : PERSONAL_PATH[kind];
      let pinned = false;
      const socket = new WebSocket(origin + path, {
        localAddress: host, ca, rejectUnauthorized: true, perMessageDeflate: false,
        handshakeTimeout: 4000, maxPayload: 1048576, followRedirects: false,
        checkServerIdentity(_, cert) {
          const spki = new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
          pinned = createHash('sha256').update(spki).digest('base64url') === pin;
          if (!pinned) return new Error('pin mismatch');
        },
      });
      socket.on('error', () => socket.terminate());
      await once(socket, 'open');
      assert.ok(pinned);
      socket.once('close', code => wire.close(code));
      socket.on('message', (data, binary) => {
        if (binary) socket.terminate();
        else wire.text(data.toString('utf8'));
      });
      return {
        sendText(text) { socket.send(text); },
        async detach() {
          if (socket.readyState === WebSocket.CLOSED) return;
          const end = once(socket, 'close', { signal: AbortSignal.timeout(4000) });
          socket.close();
          await end;
        },
      };
    },
  };
}
