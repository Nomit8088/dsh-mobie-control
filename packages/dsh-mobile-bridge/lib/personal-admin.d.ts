import type { IncomingMessage, ServerResponse } from 'node:http';
interface Peer {
    id: string;
    principal: {
        kind: string;
    };
    signal: AbortSignal;
}
interface WebServer {
    getOrigin(): string;
    register?(route: {
        kind: 'exact';
        path: string;
        auth: 'required';
        handler(request: IncomingMessage, response: ServerResponse, peer?: Peer): Promise<void>;
    }): () => void;
}
/** RC1 admits an authenticated Peer before invoking a WebRoute handler. Fetch routes lack the raw socket. */
export declare function createPersonalAdmin(ctx: {
    webServer?: WebServer;
}, service: {
    execute(input: unknown, guard?: () => void): Promise<unknown>;
    now?(): number;
}): () => void;
export {};
