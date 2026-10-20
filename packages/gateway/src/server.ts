import { createServer, type Server as HttpsServer } from "node:https";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { GatewayDb } from "./db.ts";
import { GatewayRouter } from "./router.ts";
import { HttpHandler } from "./routes.ts";
import { UplinkHandler } from "./uplink.ts";
import { ConnectHandler } from "./connect.ts";
import { getOrCreateGatewayTls, type GatewayTlsMaterial } from "./tls.ts";
import type { GatewayConfig } from "./types.ts";

export class GatewayServer {
  readonly config: Required<GatewayConfig>;
  readonly db: GatewayDb;
  readonly router: GatewayRouter;
  readonly gatewayId: string;
  tlsMaterial!: GatewayTlsMaterial;

  private httpsServer?: HttpsServer;
  private adminServer?: HttpServer;
  private uplinkWss?: WebSocketServer;
  private connectWss?: WebSocketServer;

  constructor(config: GatewayConfig) {
    this.config = {
      port: config.port ?? 8443,
      host: config.host ?? "0.0.0.0",
      adminPort: config.adminPort ?? 8444,
      adminHost: config.adminHost ?? "127.0.0.1",
      dataDir: config.dataDir,
      gatewayId: config.gatewayId ?? "",
      sessionTtlMs: config.sessionTtlMs ?? 12 * 3600 * 1000,
      challengeTtlMs: config.challengeTtlMs ?? 5 * 60 * 1000,
      joinCodeTtlMs: config.joinCodeTtlMs ?? 10 * 60 * 1000,
      publicIp: config.publicIp ?? "",
      tls: config.tls ?? { certPem: "", keyPem: "", spkiFingerprint: "" },
    };

    const dbPath = this.config.dataDir === ":memory:" ? ":memory:" : join(this.config.dataDir, "gateway.sqlite");
    this.db = new GatewayDb(dbPath);
    this.gatewayId = this.config.gatewayId || this.db.getGatewayId();
    this.router = new GatewayRouter();
  }

  async start(): Promise<{ port: number; spkiFingerprint: string }> {
    if (this.config.tls.certPem && this.config.tls.keyPem) {
      this.tlsMaterial = this.config.tls;
    } else {
      this.tlsMaterial = await getOrCreateGatewayTls(this.config.dataDir, this.config.publicIp || undefined);
    }

    const httpHandler = new HttpHandler(
      this.db,
      this.router,
      this.gatewayId,
      this.config.sessionTtlMs,
      this.config.challengeTtlMs
    );
    const uplinkHandler = new UplinkHandler(this.db, this.router, this.gatewayId);
    const connectHandler = new ConnectHandler(this.db, this.router, this.gatewayId);

    this.uplinkWss = new WebSocketServer({ noServer: true });
    this.connectWss = new WebSocketServer({ noServer: true });

    this.httpsServer = createServer({
      cert: this.tlsMaterial.certPem,
      key: this.tlsMaterial.keyPem,
    }, (req, res) => {
      httpHandler.handle(req, res).catch((err) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "server-error", message: (err as Error).message }));
      });
    });

    this.httpsServer.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname === "/v1/uplink") {
        this.uplinkWss!.handleUpgrade(req, socket, head, (ws) => {
          uplinkHandler.handleConnection(ws);
        });
      } else if (url.pathname === "/v1/connect") {
        this.connectWss!.handleUpgrade(req, socket, head, (ws) => {
          connectHandler.handleConnection(ws);
        });
      } else {
        socket.destroy();
      }
    });

    // Start HTTPS listener
    await new Promise<void>((resolve, reject) => {
      this.httpsServer!.listen(this.config.port, this.config.host, () => {
        resolve();
      });
      this.httpsServer!.on("error", reject);
    });

    const address = this.httpsServer.address();
    const actualPort = typeof address === "object" && address ? address.port : this.config.port;

    return {
      port: actualPort,
      spkiFingerprint: this.tlsMaterial.spkiFingerprint,
    };
  }

  async close(): Promise<void> {
    if (this.uplinkWss) {
      for (const client of this.uplinkWss.clients) {
        try { client.close(1001, "server-shutting-down"); } catch {}
      }
      this.uplinkWss.close();
    }
    if (this.connectWss) {
      for (const client of this.connectWss.clients) {
        try { client.close(1001, "server-shutting-down"); } catch {}
      }
      this.connectWss.close();
    }
    if (this.httpsServer) {
      await new Promise<void>((resolve) => this.httpsServer!.close(() => resolve()));
    }
    if (this.adminServer) {
      await new Promise<void>((resolve) => this.adminServer!.close(() => resolve()));
    }
    this.db.close();
  }
}
