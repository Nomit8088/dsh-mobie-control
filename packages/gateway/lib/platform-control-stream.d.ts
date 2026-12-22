import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { PlatformApi } from './platform-api.ts';
/** Single-request upgrade handler for Bridge host-proof authenticated control reads. */
export declare function createControlStreamHandler(api: PlatformApi, expectedHost: string): {
    handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
    close: () => void;
};
/** Only host-proof authenticated reads. Writes and ACKs retain independent HTTPS proofs. */
export declare function installControlStream(server: Server, api: PlatformApi, expectedHost: string): () => void;
