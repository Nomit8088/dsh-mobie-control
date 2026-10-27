#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { GatewayServer } from "./server.ts";
import { GatewayDb } from "./db.ts";

const options = {
  command: { type: "string" as const },
  port: { type: "string" as const, default: "8443" },
  host: { type: "string" as const, default: "0.0.0.0" },
  "data-dir": { type: "string" as const, default: "./data" },
  "public-ip": { type: "string" as const },
  purpose: { type: "string" as const, default: "host-enroll" },
  "host-id": { type: "string" as const },
  "device-id": { type: "string" as const },
  "binding-id": { type: "string" as const },
  kind: { type: "string" as const },
  since: { type: "string" as const },
  limit: { type: "string" as const, default: "50" },
  // Only needed when the release key is rotated: otherwise the gateway verifies
  // update manifests with the same key the app pins (docs/shared/protocol.md §15.4).
  "update-public-key": { type: "string" as const },
  help: { type: "boolean" as const, short: "h" },
};

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options,
    allowPositionals: true,
  });

  const cmd = positionals[0] || "start";
  const dataDir = resolve(process.cwd(), values["data-dir"]!);

  if (values.help || cmd === "help") {
    console.log(`
DSH Mobile Gateway (Node.js + SQLite)

Usage:
  node src/cli.ts start [--port 8443] [--data-dir ./data] [--public-ip <ip>]
                       [--update-public-key <base64url>]
  node src/cli.ts join-code [--purpose host-enroll|device-enroll] [--data-dir ./data]
  node src/cli.ts revoke [--binding-id <id>] [--device-id <id>] [--host-id <id>] [--data-dir ./data]
  node src/cli.ts status [--data-dir ./data]
  node src/cli.ts audit [--kind <kind>] [--since <epoch-ms>] [--limit 50] [--data-dir ./data]
`);
    return;
  }

  if (cmd === "join-code") {
    const db = new GatewayDb(resolve(dataDir, "gateway.sqlite"));
    const purpose = values.purpose === "device-enroll" ? "device-enroll" : "host-enroll";
    const code = db.createJoinCode(purpose);
    console.log(`Generated single-use join code (${purpose}): ${code}`);
    console.log(`Expires in 10 minutes.`);
    db.close();
    return;
  }

  if (cmd === "revoke") {
    const db = new GatewayDb(resolve(dataDir, "gateway.sqlite"));
    if (values["binding-id"]) {
      const ok = db.revokeBinding(values["binding-id"]);
      console.log(`Revoke binding ${values["binding-id"]}: ${ok ? "success" : "not found or already revoked"}`);
    }
    if (values["device-id"]) {
      const ok = db.revokeDevice(values["device-id"]);
      console.log(`Revoke device ${values["device-id"]}: ${ok ? "success" : "not found or already revoked"}`);
    }
    if (values["host-id"]) {
      const ok = db.revokeHost(values["host-id"]);
      console.log(`Revoke host ${values["host-id"]}: ${ok ? "success" : "not found or already revoked"}`);
    }
    db.close();
    return;
  }

  if (cmd === "status") {
    const db = new GatewayDb(resolve(dataDir, "gateway.sqlite"));
    console.log(`Gateway ID: ${db.getGatewayId()}`);
    console.log(`Database: ${resolve(dataDir, "gateway.sqlite")}`);
    db.close();
    return;
  }

  if (cmd === "audit") {
    const db = new GatewayDb(resolve(dataDir, "gateway.sqlite"));
    const items = db.listAudit({
      kind: values.kind,
      since: values.since ? Number(values.since) : 0,
      limit: Number(values.limit ?? "50"),
    });
    for (const row of items) {
      console.log(`${new Date(row.at).toISOString()}  ${row.kind}  actor=${row.actor ?? "-"}  subject=${row.subject ?? "-"}  ${row.detail ?? ""}`);
    }
    db.close();
    return;
  }

  if (cmd === "start") {
    const port = Number(values.port);
    const server = new GatewayServer({
      port,
      host: values.host,
      dataDir,
      publicIp: values["public-ip"],
      // An explicit empty string cannot be expressed through the CLI; rotation is
      // the only reason to pass this at all.
      updatePublicKey: values["update-public-key"],
    });

    const info = await server.start();
    console.log(`
======================================================
  DSH Mobile Gateway listening on ${values.host}:${info.port}
  Gateway ID:          ${info.gatewayId}
  SPKI Pin:            ${info.spkiFingerprint}
  Worker credential:   ${info.workerCredential}
  Admin (loopback):    http://127.0.0.1:${info.adminPort}
  Admin token:         ${info.adminToken}
  Database:            ${resolve(dataDir, "gateway.sqlite")}
======================================================
`);

    const shutdown = async () => {
      console.log("\nShutting down Gateway...");
      await server.close();
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
