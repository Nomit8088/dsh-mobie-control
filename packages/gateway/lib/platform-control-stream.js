import { WebSocket, WebSocketServer } from 'ws';
import { CONTROL_STREAM_PATH, CONTROL_STREAM_VERSION, CONTROL_STREAM_MAX_BYTES, isControlStreamRead } from '@dsh-mobile/protocol';
import { header } from "./platform-http-wire.js";
import { requirePlatform, PlatformHttpError } from "./platform-common.js";
/** Single-request upgrade handler for Bridge host-proof authenticated control reads. */
export function createControlStreamHandler(api, expectedHost) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
    const sessions = new Set();
    let stopped = false;
    function handleUpgrade(req, socket, head) {
        socket.on('error', () => socket.destroy());
        try {
            requirePlatform(!stopped && req.url === CONTROL_STREAM_PATH && req.method === 'GET', 'resource/not-found');
            requirePlatform(req.socket.remoteAddress === '127.0.0.1' && header(req, 'host') === expectedHost, 'permission/denied');
            requirePlatform(header(req, 'sec-websocket-protocol') === CONTROL_STREAM_VERSION);
            const actor = api.authorizeStream(req);
            wss.handleUpgrade(req, socket, head, ws => {
                let seq = 0, busy = false;
                let session;
                const idle = setTimeout(close, 35_000);
                const lifetime = setTimeout(close, 15 * 60_000);
                function close() {
                    if (!sessions.delete(close))
                        return;
                    clearTimeout(idle);
                    clearTimeout(lifetime);
                    session?.detach();
                    ws.terminate();
                }
                sessions.add(close);
                ws.on('error', close).on('close', close);
                try {
                    session = api.attachStream(actor, close);
                }
                catch {
                    close();
                    return;
                }
                ws.on('message', async (data, binary) => {
                    if (busy || binary || !sessions.has(close))
                        return close();
                    busy = true;
                    try {
                        const frame = JSON.parse(data.toString());
                        if (!isControlStreamRead(frame, ++seq))
                            return close();
                        idle.refresh();
                        const poll = await session.read(frame);
                        if (!poll || ws.readyState !== WebSocket.OPEN)
                            return close();
                        const response = JSON.stringify({ seq, poll });
                        if (Buffer.byteLength(response) > CONTROL_STREAM_MAX_BYTES)
                            return close();
                        ws.send(response, error => { if (error)
                            close(); });
                    }
                    catch {
                        close();
                    }
                    finally {
                        busy = false;
                    }
                });
            });
        }
        catch (error) {
            const status = error instanceof PlatformHttpError ? error.status : 503;
            socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        }
    }
    function close() {
        if (stopped)
            return;
        stopped = true;
        for (const closeSession of sessions)
            closeSession();
        wss.close();
    }
    return { handleUpgrade, close };
}
/** Only host-proof authenticated reads. Writes and ACKs retain independent HTTPS proofs. */
export function installControlStream(server, api, expectedHost) {
    const handler = createControlStreamHandler(api, expectedHost);
    server.on('upgrade', handler.handleUpgrade);
    return handler.close;
}
