import { createServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { GatewayDb } from "./db.js";
import { GatewayRouter, RELAY_PHONE_FRAME_MAX_BYTES, RELAY_UPLINK_FRAME_MAX_BYTES } from "./router.js";
import { HttpHandler } from "./routes.js";
import { UpdateRoutes } from "./updates.js";
import { UpdatesAdmin, DEFAULT_UPDATE_PUBLIC_KEY } from "./update-admin.js";
import { UplinkHandler } from "./uplink.js";
import { ConnectHandler } from "./connect.js";
import { AdminHandler } from "./admin.js";
import { RateLimiter } from "./rate-limit.js";
import { loadOrCreateAdminToken, loadOrCreateWorkerCredential } from "./credentials.js";
import { getOrCreateGatewayTls } from "./tls.js";
const AUDIT_RETENTION_MS = 30 * 24 * 3600 * 1000;
export class GatewayServer {
    config;
    db;
    router;
    gatewayId;
    tlsMaterial;
    adminToken = "";
    workerCredential = "";
    httpHandler;
    httpsServer;
    adminServer;
    uplinkWss;
    connectWss;
    maintenanceTimer;
    revalidateTimer;
    constructor(config) {
        this.config = {
            port: config.port ?? 8443,
            host: config.host ?? "0.0.0.0",
            adminPort: config.adminPort ?? (config.port === 0 ? 0 : 8444),
            adminHost: config.adminHost ?? "127.0.0.1",
            dataDir: config.dataDir,
            gatewayId: config.gatewayId ?? "",
            sessionTtlMs: config.sessionTtlMs ?? 12 * 3600 * 1000,
            challengeTtlMs: config.challengeTtlMs ?? 5 * 60 * 1000,
            joinCodeTtlMs: config.joinCodeTtlMs ?? 10 * 60 * 1000,
            publicIp: config.publicIp ?? "",
            adminToken: config.adminToken ?? "",
            workerCredential: config.workerCredential ?? "",
            rateLimitMax: config.rateLimitMax ?? 5,
            rateLimitWindowMs: config.rateLimitWindowMs ?? 60_000,
            uplinkTimeoutMs: config.uplinkTimeoutMs ?? 45_000,
            revalidateIntervalMs: config.revalidateIntervalMs ?? 60_000,
            revalidateGraceMs: config.revalidateGraceMs ?? 10_000,
            tls: config.tls ?? { certPem: "", keyPem: "", spkiFingerprint: "" },
            // An explicit "" disables the update endpoints; only an ABSENT value derives
            // the default, and a memory-only data dir has no directory to derive one from.
            updatesDir: config.updatesDir ?? (config.dataDir === ":memory:" ? "" : join(config.dataDir, "updates")),
            // An explicit null/"" means "cannot verify", which fails activation closed
            // rather than silently accepting an unchecked manifest. Only an ABSENT value
            // derives the pinned release key that the app itself uses — `??` here would
            // turn an explicit "no key" back into "verify with the pinned key".
            updatePublicKey: config.updatePublicKey === undefined
                ? DEFAULT_UPDATE_PUBLIC_KEY
                : config.updatePublicKey,
        };
        const dbPath = this.config.dataDir === ":memory:" ? ":memory:" : join(this.config.dataDir, "gateway.sqlite");
        this.db = new GatewayDb(dbPath);
        this.gatewayId = this.config.gatewayId || this.db.getGatewayId();
        this.router = new GatewayRouter();
    }
    async start() {
        if (this.config.dataDir !== ":memory:") {
            if (!this.config.adminToken) {
                const loaded = await loadOrCreateAdminToken(this.config.dataDir);
                this.adminToken = loaded.value;
            }
            else {
                this.adminToken = this.config.adminToken;
            }
            if (!this.config.workerCredential) {
                const loaded = await loadOrCreateWorkerCredential(this.config.dataDir);
                this.workerCredential = loaded.value;
            }
            else {
                this.workerCredential = this.config.workerCredential;
            }
        }
        else {
            this.adminToken = this.config.adminToken || "test-admin-token";
            this.workerCredential = this.config.workerCredential || "test-worker-credential";
        }
        this.db.pruneAudit(AUDIT_RETENTION_MS);
        if (this.config.tls.certPem && this.config.tls.keyPem) {
            this.tlsMaterial = this.config.tls;
        }
        else {
            this.tlsMaterial = await getOrCreateGatewayTls(this.config.dataDir, this.config.publicIp || undefined);
        }
        const limiter = new RateLimiter(this.config.rateLimitMax, this.config.rateLimitWindowMs);
        this.httpHandler = new HttpHandler(this.db, this.router, this.gatewayId, this.config.sessionTtlMs, this.config.challengeTtlMs, limiter);
        const uplinkHandler = new UplinkHandler(this.db, this.router, this.gatewayId, this.workerCredential);
        const connectHandler = new ConnectHandler(this.db, this.router, this.gatewayId);
        // Authenticated write path for the same publish directory the anonymous route
        // above only reads (docs/shared/protocol.md §15.4). It lives on the loopback admin
        // server, so the only writer is an operator who already holds admin.token.
        const updatesAdmin = new UpdatesAdmin({
            updatesDir: this.config.updatesDir,
            db: this.db,
            publicKey: this.config.updatePublicKey,
        });
        const adminHandler = new AdminHandler(this.db, this.router, this.adminToken, this.gatewayId, updatesAdmin);
        // Public read-only APK distribution (docs/shared/protocol.md §15). Kept separate from
        // HttpHandler because it answers anonymously by design: a phone must be able to
        // ask "is there a newer build?" before it holds any session token.
        const updateRoutes = new UpdateRoutes({
            updatesDir: this.config.updatesDir,
            db: this.db,
        });
        this.uplinkWss = new WebSocketServer({ noServer: true, maxPayload: RELAY_UPLINK_FRAME_MAX_BYTES });
        this.connectWss = new WebSocketServer({ noServer: true, maxPayload: RELAY_PHONE_FRAME_MAX_BYTES });
        this.httpsServer = createServer({
            cert: this.tlsMaterial.certPem,
            key: this.tlsMaterial.keyPem,
        }, (req, res) => {
            // Update distribution is matched first and answers anonymously; it never
            // reaches the auth/relay handlers below.
            const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
            void updateRoutes.handle(req, res, pathname).then((handled) => {
                if (handled)
                    return;
                this.httpHandler.handle(req, res).catch((err) => {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: "server-error", message: err.message }));
                });
            }).catch((err) => {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "server-error", message: err.message }));
            });
        });
        this.httpsServer.on("upgrade", (req, socket, head) => {
            const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
            // The gateway relays many small JSON frames per phone interaction. Nagle
            // would batch them behind an ACK on every hop (phone → gateway → uplink),
            // so a single tap pays two RTTs of added latency. TCP keepalive keeps a
            // NAT/cellular idle path from silently dropping the relay socket.
            const raw = req.socket;
            raw.setNoDelay(true);
            raw.setKeepAlive(true, 30_000);
            if (url.pathname === "/v1/uplink") {
                this.uplinkWss.handleUpgrade(req, socket, head, (ws) => {
                    uplinkHandler.handleConnection(ws);
                });
            }
            else if (url.pathname === "/v1/connect") {
                this.connectWss.handleUpgrade(req, socket, head, (ws) => {
                    connectHandler.handleConnection(ws);
                });
            }
            else {
                socket.destroy();
            }
        });
        await new Promise((resolve, reject) => {
            this.httpsServer.listen(this.config.port, this.config.host, () => {
                resolve();
            });
            this.httpsServer.on("error", reject);
        });
        this.adminServer = createHttpServer((req, res) => {
            adminHandler.handle(req, res).catch((err) => {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "server-error", message: err.message }));
            });
        });
        await new Promise((resolve, reject) => {
            this.adminServer.listen(this.config.adminPort, this.config.adminHost, () => resolve());
            this.adminServer.on("error", reject);
        });
        this.maintenanceTimer = setInterval(() => {
            this.httpHandler?.sweep();
            this.router.reapStaleUplinks(Date.now(), this.config.uplinkTimeoutMs);
            this.router.reapStaleRevalidates(Date.now(), this.config.revalidateGraceMs);
        }, 10_000);
        this.maintenanceTimer.unref?.();
        this.revalidateTimer = setInterval(() => {
            this.router.sendRevalidateRound();
        }, this.config.revalidateIntervalMs);
        this.revalidateTimer.unref?.();
        const address = this.httpsServer.address();
        const actualPort = typeof address === "object" && address ? address.port : this.config.port;
        const adminAddress = this.adminServer.address();
        const actualAdminPort = typeof adminAddress === "object" && adminAddress ? adminAddress.port : this.config.adminPort;
        return {
            port: actualPort,
            adminPort: actualAdminPort,
            spkiFingerprint: this.tlsMaterial.spkiFingerprint,
            adminToken: this.adminToken,
            workerCredential: this.workerCredential,
            gatewayId: this.gatewayId,
        };
    }
    async close() {
        if (this.maintenanceTimer)
            clearInterval(this.maintenanceTimer);
        if (this.revalidateTimer)
            clearInterval(this.revalidateTimer);
        if (this.uplinkWss) {
            for (const client of this.uplinkWss.clients) {
                try {
                    client.close(1001, "server-shutting-down");
                }
                catch { }
            }
            this.uplinkWss.close();
        }
        if (this.connectWss) {
            for (const client of this.connectWss.clients) {
                try {
                    client.close(1001, "server-shutting-down");
                }
                catch { }
            }
            this.connectWss.close();
        }
        if (this.httpsServer) {
            await new Promise((resolve) => this.httpsServer.close(() => resolve()));
        }
        if (this.adminServer) {
            await new Promise((resolve) => this.adminServer.close(() => resolve()));
        }
        this.db.close();
    }
}
