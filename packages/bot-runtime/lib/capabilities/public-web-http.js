import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { BotError } from "@dsh-mobile/protocol";
import { resolveAndValidateEgressTarget } from "./egress-proxy.js";
export const PUBLIC_WEB_TIMEOUT_MS = 10_000;
export async function withPublicWebDeadline(signal, run) {
    const deadline = AbortSignal.timeout(PUBLIC_WEB_TIMEOUT_MS);
    const combined = AbortSignal.any([signal, deadline]);
    let rejectAbort;
    const aborted = new Promise((_, reject) => {
        rejectAbort = () => reject(new BotError(signal.aborted ? "turn/cancelled" : "search/timeout", signal.aborted ? undefined : "The public web request timed out"));
    });
    if (combined.aborted)
        rejectAbort();
    else
        combined.addEventListener("abort", rejectAbort, { once: true });
    try {
        return await Promise.race([aborted, combined.aborted ? aborted : run(combined)]);
    }
    finally {
        combined.removeEventListener("abort", rejectAbort);
    }
}
export async function requestPublicWeb(url, port, headers, signal, options, init = {}) {
    signal.throwIfAborted();
    const check = await resolveAndValidateEgressTarget(url.hostname, port, options);
    // The DNS lookup can finish after a cancellation. Recheck before opening a socket.
    signal.throwIfAborted();
    const target = check.pinned;
    if (!target) {
        if (check.reason === "dns_resolution_failed" || check.reason === "dns_empty") {
            throw new BotError("search/failed", "Could not resolve the public hostname");
        }
        throw new BotError("capability/forbidden", "The destination is blocked by public web policy");
    }
    const secure = url.protocol === "https:";
    const request = options.request ?? (secure ? httpsRequest : httpRequest);
    // Use a fresh direct agent even when Node's global agent is configured from proxy environment variables.
    const agent = secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false });
    try {
        return await new Promise((resolve, reject) => {
            const req = request({
                protocol: url.protocol,
                hostname: target.pinnedIp,
                family: target.family,
                port: target.port,
                ...(secure ? { servername: url.hostname, rejectUnauthorized: true } : {}),
                method: init.method ?? "GET",
                path: url.pathname + url.search,
                headers: {
                    ...headers,
                    host: url.host,
                    connection: "close",
                    "accept-encoding": "identity",
                    ...(init.body === undefined ? {} : { "content-length": String(Buffer.byteLength(init.body)) }),
                },
                maxHeaderSize: 16 * 1024,
                agent,
                signal,
            }, response => {
                response.once("close", () => agent.destroy());
                resolve(response);
            });
            req.once("error", reject);
            if (init.body !== undefined)
                req.write(init.body);
            req.end();
        });
    }
    catch (error) {
        agent.destroy();
        throw error;
    }
}
export function publicWebMimeType(response) {
    return response.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
}
export async function readPublicWebBody(response, limit) {
    const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
    if (encoding && encoding !== "identity")
        throw new BotError("search/failed", "Unsupported public web response encoding");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
        const room = limit - bytes;
        if (chunk.length > room) {
            chunks.push(chunk.subarray(0, room));
            return { body: Buffer.concat(chunks, limit), truncated: true };
        }
        chunks.push(chunk);
        bytes += chunk.length;
    }
    return { body: Buffer.concat(chunks, bytes), truncated: false };
}
