import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer, request } from "node:http";
import { BlockList, connect, isIP } from "node:net";
// Mirror the Bot sandbox boundary. The daemon ships independently of the runtime.
const reserved = new BlockList();
for (const range of [
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
    "203.0.113.0/24", "224.0.0.0/3", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
]) {
    const [ip, bits] = range.split("/");
    reserved.addSubnet(ip, Number(bits), ip.includes(":") ? "ipv6" : "ipv4");
}
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
export function publicAddress(ip) {
    if (isIP(ip) === 4)
        return !reserved.check(ip, "ipv4");
    return isIP(ip) === 6 && !ip.includes("%") && publicV6.check(ip, "ipv6") && !reserved.check(ip, "ipv6");
}
function publicName(host) {
    return host.length <= 253 && !isIP(host)
        && !/\.(?:localhost|local|internal|lan|home|arpa|ts\.net|localdomain|corp|intranet|private)$/i.test(host)
        && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(host);
}
export function browserUrl(raw) {
    try {
        const url = new URL(raw);
        return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.port
            && publicName(url.hostname) ? url : null;
    }
    catch {
        return null;
    }
}
export async function pinnedAddress(host, resolve = name => lookup(name, { all: true })) {
    if (!publicName(host))
        throw new Error("Non-public host");
    const records = await resolve(host);
    if (!records.length || !records.every(record => publicAddress(record.address)))
        throw new Error("Non-public DNS result");
    return (records.find(record => isIP(record.address) === 4) ?? records[0]).address;
}
function stripHopHeaders(headers) {
    const clean = { ...headers };
    for (const key of ["proxy-authorization", "proxy-authenticate", "proxy-connection", "connection", "keep-alive",
        "transfer-encoding", "upgrade", "trailer", "te", ...(headers.connection ?? "").toLowerCase().split(",")]) {
        delete clean[key.trim()];
    }
    return clean;
}
/** One ephemeral, credentialed loopback proxy per Chrome instance. No direct fallback. */
export async function startBrowserProxy(resolve) {
    const username = randomBytes(12).toString("hex");
    const password = randomBytes(32).toString("hex");
    const auth = Buffer.from(`Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
    function authorized(req) {
        const value = Buffer.from(req.headers["proxy-authorization"] ?? "");
        return value.length === auth.length && timingSafeEqual(value, auth);
    }
    let closed = false;
    const sockets = new Set();
    function track(socket) {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.setTimeout(90_000, () => socket.destroy());
        if (closed)
            socket.destroy();
    }
    const server = createServer(async (req, res) => {
        if (!authorized(req)) {
            res.writeHead(407, { "proxy-authenticate": 'Basic realm="Browser"' }).end();
            return;
        }
        const url = browserUrl(req.url ?? "");
        if (url?.protocol !== "http:") {
            res.writeHead(403).end();
            return;
        }
        try {
            const host = await pinnedAddress(url.hostname, resolve);
            if (closed || res.destroyed)
                return;
            const upstream = request({
                method: req.method, host, port: 80, agent: false, path: url.pathname + url.search,
                headers: { ...stripHopHeaders(req.headers), host: url.hostname },
            }, response => {
                response.on("error", () => res.destroy());
                res.writeHead(response.statusCode ?? 502, stripHopHeaders(response.headers));
                response.pipe(res);
            });
            upstream.once("socket", track);
            upstream.on("error", () => res.destroy());
            res.on("close", () => upstream.destroy());
            req.pipe(upstream);
        }
        catch {
            res.writeHead(403).end();
        }
    });
    server.on("connection", track);
    server.on("connect", async (req, client, head) => {
        client.on("error", () => client.destroy());
        if (!authorized(req)) {
            client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Browser"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
            return;
        }
        const match = /^([a-z0-9.-]+):443$/i.exec(req.url ?? "");
        try {
            if (!match)
                throw new Error("Bad authority");
            const host = await pinnedAddress(match[1], resolve);
            if (closed || client.destroyed)
                return;
            const upstream = connect({ host, port: 443 }, () => {
                client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (head.length)
                    upstream.write(head);
                client.pipe(upstream).pipe(client);
            });
            track(upstream);
            upstream.on("error", () => client.destroy());
            upstream.on("close", () => client.destroy());
            client.on("close", () => upstream.destroy());
        }
        catch {
            client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        }
    });
    await new Promise((ok, fail) => {
        server.once("error", fail);
        server.listen(0, "127.0.0.1", ok);
    });
    const address = server.address();
    if (!address || typeof address === "string")
        throw new Error("Proxy unavailable");
    return {
        proxy: { server: `http://127.0.0.1:${address.port}`, username, password, bypass: "<-loopback>" },
        close() {
            closed = true;
            server.close();
            for (const socket of sockets)
                socket.destroy();
        },
    };
}
