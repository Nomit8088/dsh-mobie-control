import type { Server } from 'node:http';
import type { PlatformApi } from './platform-api.ts';
/** Only host-proof authenticated reads. Writes and ACKs retain independent HTTPS proofs. */
export declare function installControlStream(server: Server, api: PlatformApi, expectedHost: string): () => void;
