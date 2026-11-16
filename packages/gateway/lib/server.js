import { createServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { GatewayDb } from "./db.js";
import { UpdateRoutes } from "./updates.js";
import { UpdatesAdmin, DEFAULT_UPDATE_PUBLIC_KEY } from "./update-admin.js";
import { AdminHandler } from "./admin.js";
import { loadOrCreateAdminToken, removeLegacyWorkerCredential } from "./credentials.js";
import { getOrCreateGatewayTls } from "./tls.js";
const AUDIT_RETENTION_MS = 30 * 24 * 3600 * 1000;
function sendJson(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
}
export class GatewayServer {
    config;
    db;
    gatewayId;
    tlsMaterial;
    adminToken = "";
    httpsServer;
    adminServer;
    constructor(config) {
        this.config = {
            port: config.port ?? 8443,
            host: config.host ?? "0.0.0.0",
            adminPort: config.adminPort ?? (config.port === 0 ? 0 : 8444),
            adminHost: config.adminHost ?? "127.0.0.1",
            dataDir: config.dataDir,
            gatewayId: config.gatewayId ?? "",
            publicIp: config.publicIp ?? "",
            adminToken: config.adminToken ?? "",
            tls: config.tls ?? { certPem: "", keyPem: "", spkiFingerprint: "" },
            // An explicit empty directory disables distribution and management.
            updatesDir: config.updatesDir ?? (config.dataDir === ":memory:" ? "" : join(config.dataDir, "updates")),
            // Explicit null/empty keys fail activation closed. Only omission uses the pinned key.
            updatePublicKey: config.updatePublicKey === undefined ? DEFAULT_UPDATE_PUBLIC_KEY : config.updatePublicKey,
        };
        const dbPath = this.config.dataDir === ":memory:" ? ":memory:" : join(this.config.dataDir, "gateway.sqlite");
        this.db = new GatewayDb(dbPath);
        this.gatewayId = this.config.gatewayId || this.db.getGatewayId();
    }
    async start() {
        if (this.config.dataDir !== ":memory:") {
            await removeLegacyWorkerCredential(this.config.dataDir);
            this.adminToken = this.config.adminToken || (await loadOrCreateAdminToken(this.config.dataDir)).value;
        }
        else {
            this.adminToken = this.config.adminToken || "test-admin-token";
        }
        this.db.pruneAudit(AUDIT_RETENTION_MS);
        this.tlsMaterial = this.config.tls.certPem && this.config.tls.keyPem
            ? this.config.tls
            : await getOrCreateGatewayTls(this.config.dataDir, this.config.publicIp || undefined);
        const updatesAdmin = new UpdatesAdmin({
            updatesDir: this.config.updatesDir,
            db: this.db,
            publicKey: this.config.updatePublicKey,
        });
        const adminHandler = new AdminHandler(this.db, this.adminToken, this.gatewayId, updatesAdmin, Boolean(this.config.updatesDir));
        const updateRoutes = new UpdateRoutes({ updatesDir: this.config.updatesDir, db: this.db });
        this.httpsServer = createServer({
            cert: this.tlsMaterial.certPem,
            key: this.tlsMaterial.keyPem,
        }, (req, res) => {
            const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
            if (req.method === "GET" && pathname === "/health") {
                sendJson(res, 200, { status: "ok", gatewayId: this.gatewayId, service: "apk-distribution", updatesEnabled: Boolean(this.config.updatesDir) });
                return;
            }
            void updateRoutes.handle(req, res, pathname).then((handled) => {
                if (!handled)
                    sendJson(res, 404, { error: "not-found", message: "endpoint not found" });
            }).catch((err) => {
                if (res.headersSent)
                    res.destroy(err);
                else
                    sendJson(res, 500, { error: "server-error", message: err.message });
            });
        });
        // Distribution never accepts WebSockets, including retired uplink/connect URLs.
        this.httpsServer.on("upgrade", (_req, socket) => {
            socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        });
        await new Promise((resolve, reject) => {
            this.httpsServer.once("error", reject);
            this.httpsServer.listen(this.config.port, this.config.host, resolve);
        });
        this.adminServer = createHttpServer((req, res) => {
            void adminHandler.handle(req, res).catch((err) => {
                if (res.headersSent)
                    res.destroy(err);
                else
                    sendJson(res, 500, { error: "server-error", message: err.message });
            });
        });
        await new Promise((resolve, reject) => {
            this.adminServer.once("error", reject);
            this.adminServer.listen(this.config.adminPort, this.config.adminHost, resolve);
        });
        const address = this.httpsServer.address();
        const adminAddress = this.adminServer.address();
        return {
            port: typeof address === "object" && address ? address.port : this.config.port,
            adminPort: typeof adminAddress === "object" && adminAddress ? adminAddress.port : this.config.adminPort,
            spkiFingerprint: this.tlsMaterial.spkiFingerprint,
            adminToken: this.adminToken,
            gatewayId: this.gatewayId,
        };
    }
    async close() {
        if (this.httpsServer)
            await new Promise((resolve) => this.httpsServer.close(() => resolve()));
        if (this.adminServer)
            await new Promise((resolve) => this.adminServer.close(() => resolve()));
        this.db.close();
    }
}
