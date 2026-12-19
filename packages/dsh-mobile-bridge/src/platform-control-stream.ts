import { WebSocket } from 'ws';
import {
  CONTROL_STREAM_HEADER, CONTROL_STREAM_HELLO, CONTROL_STREAM_MAX_BYTES, CONTROL_STREAM_PATH,
  CONTROL_STREAM_VERSION, CONTROL_STREAM_WAIT_MS, isControlStreamReply,
} from '@dsh-mobile/protocol';
import { platformRetryAfterMs, signPlatformRequest, type PlatformHttpTransport, type PlatformIdentityFields, type PlatformProofKey } from './platform-http.ts';
import type { WireControlPoll } from './platform-control.ts';

/** Owned by a single control client. No speculative parallel polls or replay of ACKs. */
export class ControlStream {
  private ws?: WebSocket;
  private seq = 0;
  private negotiated = false;
  private retryAt = 0;
  private readonly stop = new AbortController();
  private fallbacks = 0;
  private lastFailure?: 'upgrade' | 'read' | 'timeout';
  private lastReplyAt?: number;

  get diagnostics() {
    return {
      negotiated: this.negotiated, connected: this.ws?.readyState === WebSocket.OPEN,
      fallbacks: this.fallbacks, lastFailure: this.lastFailure,
      lastReplyAgeMs: this.lastReplyAt === undefined ? null : Math.round(performance.now() - this.lastReplyAt),
      cooldownMs: Math.max(0, Math.round(this.retryAt - performance.now())),
    };
  }

  private disconnect() {
    this.ws?.terminate();
    this.ws = undefined;
  }

  close() {
    this.stop.abort();
    this.disconnect();
  }

  private async open(transport: PlatformHttpTransport, signer: PlatformProofKey, identity: PlatformIdentityFields) {
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(8_000)]);
    const { headers } = await signPlatformRequest(transport, signer, {
      method: 'GET', path: CONTROL_STREAM_PATH, payload: CONTROL_STREAM_HELLO, identity,
      control: true, timeoutMs: 4_000, signal,
    });
    signal.throwIfAborted();
    // Only the Node transport supplies a validated origin or an isolated loopback test URL.
    const url = new URL(CONTROL_STREAM_PATH, transport.baseUrl);
    if (url.origin !== transport.origin && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
      throw new Error('control stream origin mismatch');
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, CONTROL_STREAM_VERSION, {
      headers: { ...headers, Host: new URL(transport.origin).host }, handshakeTimeout: 4_000,
      maxPayload: CONTROL_STREAM_MAX_BYTES, perMessageDeflate: false, followRedirects: false,
    });
    this.ws = ws;
    this.seq = 0;
    ws.on('error', () => ws.terminate());
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { ws.terminate(); reject(signal.reason); };
      signal.addEventListener('abort', cancel, { once: true });
      ws.once('unexpected-response', (_, response) => {
        response.destroy();
        reject(Object.assign(new Error('control stream rejected'), {
          status: response.statusCode, retryAfterMs: platformRetryAfterMs(response.headers['retry-after']),
        }));
      });
      const failed = () => { signal.removeEventListener('abort', cancel); reject(new Error('control stream closed')); };
      ws.once('close', failed);
      ws.once('open', () => {
        signal.removeEventListener('abort', cancel);
        ws.off('close', failed);
        resolve();
      });
    });
    return ws;
  }

  private read(ws: WebSocket, afterCursor: number, reconcileOperationIds: string[], waitMs: number) {
    const seq = ++this.seq;
    return new Promise<WireControlPoll>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('control stream timed out')), waitMs + 4_000);
      const cleanup = () => {
        clearTimeout(timer);
        ws.off('close', closed).off('message', receive);
      };
      const fail = (error: Error) => { cleanup(); reject(error); };
      const closed = () => fail(new Error('control stream closed'));
      const receive = (data: import('ws').RawData, binary: boolean) => {
        cleanup();
        try {
          const reply: unknown = JSON.parse(data.toString());
          if (binary || ws !== this.ws || !isControlStreamReply(reply, seq)) throw new Error('invalid control stream reply');
          this.lastReplyAt = performance.now();
          resolve(reply.poll as WireControlPoll);
        } catch (error) { reject(error); }
      };
      ws.once('close', closed).once('message', receive);
      ws.send(JSON.stringify({ seq, afterCursor, reconcileOperationIds, waitMs }), error => { if (error) fail(error); });
    });
  }

  async poll(transport: PlatformHttpTransport, signer: PlatformProofKey, identity: PlatformIdentityFields,
    afterCursor: number, reconcileOperationIds: string[], waitMs: number): Promise<WireControlPoll> {
    this.stop.signal.throwIfAborted();
    if (waitMs > 0 && this.negotiated && performance.now() >= this.retryAt) {
      let opened = false;
      try {
        const ws = this.ws ?? await this.open(transport, signer, identity);
        opened = true;
        if (ws.readyState !== WebSocket.OPEN) throw new Error('control stream disconnected');
        return await this.read(ws, afterCursor, reconcileOperationIds, Math.min(waitMs, CONTROL_STREAM_WAIT_MS));
      } catch (error) {
        this.stop.signal.throwIfAborted();
        this.disconnect();
        this.fallbacks++;
        this.lastFailure = error instanceof Error && /timeout|timed out/i.test(error.message) ? 'timeout' : opened ? 'read' : 'upgrade';
        this.retryAt = performance.now() + (opened ? 30_000 : 300_000);
        const failure = error as { status?: number; challengeStatus?: number };
        if ([401, 403, 429].includes(failure.status ?? failure.challengeStatus ?? 0)) throw error;
        waitMs = 0;
      }
    }
    this.disconnect();
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(waitMs + 8_000)]);
    const path = '/api/v1/bridge/control';
    const { headers } = await signPlatformRequest(transport, signer, {
      method: 'GET', path, identity, payload: { afterCursor, reconcileOperationIds, waitMs },
      control: true, timeoutMs: 5_000, signal,
    });
    const response = await transport.send({ method: 'GET', path, headers, control: true, timeoutMs: waitMs + 5_000, signal });
    if (response.status !== 200) {
      throw Object.assign(new Error(`control: poll failed (${response.status})`), {
        status: response.status, retryAfterMs: platformRetryAfterMs(response.headers?.['retry-after']),
      });
    }
    this.negotiated = !!transport.baseUrl && response.headers?.[CONTROL_STREAM_HEADER] === CONTROL_STREAM_VERSION;
    return response.json<WireControlPoll>();
  }
}
