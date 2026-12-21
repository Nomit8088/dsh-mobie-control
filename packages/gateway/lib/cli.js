#!/usr/bin/env node
import { parseArgs } from "node:util";
import { existsSync } from 'node:fs';
import { resolve } from "node:path";
import { GatewayServer } from "./server.js";
import { GatewayDb } from "./db.js";
import { platformCommands, platformTimeoutCliOptions, platformTimeoutHelp, runPlatformCommand } from "./platform-cli.js";
const options = {
    ...platformTimeoutCliOptions,
    port: { type: "string" },
    host: { type: "string", default: "0.0.0.0" },
    "data-dir": { type: "string" },
    target: { type: 'string' },
    'dry-run': { type: 'boolean' },
    execute: { type: 'boolean' },
    vacuum: { type: 'boolean' },
    offline: { type: 'boolean' },
    'keep-acks': { type: 'string' },
    'keep-days': { type: 'string' },
    'release-id': { type: 'string' },
    'expected-revision': { type: 'string' },
    witness: { type: "string" },
    origin: { type: "string" },
    "signing-key-file": { type: "string" },
    "new-signing-key-file": { type: "string" },
    domain: { type: "string" },
    kid: { type: "string" },
    reason: { type: "string" },
    username: { type: "string" },
    "display-name": { type: "string" },
    "public-ip": { type: "string" },
    kind: { type: "string" },
    since: { type: "string" },
    limit: { type: "string", default: "50" },
    "update-public-key": { type: "string" },
    "apk-java-path": { type: "string" },
    "apk-apksigner-jar": { type: "string" },
    "apk-certificate-sha256": { type: "string" },
    "distribution-port": { type: "string" },
    "distribution-host": { type: "string" },
    "distribution-cert-file": { type: "string" },
    "distribution-key-file": { type: "string" },
    help: { type: "boolean", short: "h" },
};
async function main() {
    const { values, positionals } = parseArgs({ options, allowPositionals: true });
    const cmd = positionals[0] || "start";
    if (values.help || cmd === "help") {
        console.log(`
DSH Mobile Gateway — APK distribution (Node.js + SQLite)

Usage:
  node src/cli.ts start [--host 0.0.0.0] [--port 8443] [--data-dir ./data]
                       [--public-ip <ip>] [--update-public-key <base64url>]
  node src/cli.ts status [--data-dir ./data]
  node src/cli.ts audit [--kind <kind>] [--since <epoch-ms>] [--limit 50] [--data-dir ./data]
  Platform commands: ${platformCommands.join(', ')}
  Platform commands require an explicit --data-dir. Writes also require --origin and --witness.
  Signing commands require --signing-key-file. Local account commands require --username.
  --signing-key-file is the trust ROOT; leaf signing keys rotate automatically.
  platform-trust-rotate --domain dsh|bot   platform-trust-revoke --kid <kid> --reason <text>
  platform-trust-root-rotate --new-signing-key-file <PEM> (stop the service first)
  platform-maintain --target control (--dry-run | --execute [--offline --vacuum]) [--keep-acks 50] [--keep-days 30]
  platform-discard-draft --release-id <id> --expected-revision <revision> --execute
  platform-start accepts --update-public-key and optional read-only HTTPS distribution:
    --distribution-port <port> [--distribution-host 127.0.0.1]
    --distribution-cert-file <PEM> --distribution-key-file <PEM>
  platform-start HTTP timeouts take positive integer milliseconds. The deploy service uses the paired environment variables.
${platformTimeoutHelp}
  App APK admission requires all three platform-start options:
    --apk-java-path <absolute executable> --apk-apksigner-jar <absolute JAR>
    --apk-certificate-sha256 <expected Android signing certificate SHA-256>
`);
        return;
    }
    // Reject retired/unknown commands before opening or migrating any database.
    if (positionals.length > 1 || !["start", "status", "audit", ...platformCommands].includes(cmd)) {
        throw new Error(`unknown command: ${positionals.join(" ")}`);
    }
    if ((cmd !== 'platform-maintain' && [values.target, values['dry-run'], values.vacuum, values.offline,
        values['keep-acks'], values['keep-days']].some(value => value !== undefined))
        || (cmd !== 'platform-discard-draft' && (values['release-id'] !== undefined || values['expected-revision'] !== undefined))
        || (cmd !== 'platform-maintain' && cmd !== 'platform-discard-draft' && values.execute)) {
        throw new Error('maintenance options require the corresponding maintenance command');
    }
    if (cmd.startsWith('platform-')) {
        await runPlatformCommand(cmd, values);
        return;
    }
    const dataDir = resolve(process.cwd(), values["data-dir"] ?? './data');
    if (cmd === "status" || cmd === "audit") {
        const database = resolve(dataDir, 'gateway.sqlite');
        const db = existsSync(database) ? new GatewayDb(database, true) : null;
        try {
            if (cmd === "status") {
                console.log(JSON.stringify({
                    gatewayId: db?.findGatewayId() ?? null,
                    service: "apk-distribution",
                    database,
                    latestRelease: db?.listUpdateReleases(1)[0] ?? null,
                }, null, 2));
            }
            else {
                const since = values.since ? Number(values.since) : 0;
                const limit = Number(values.limit);
                if (!Number.isFinite(since) || !Number.isFinite(limit))
                    throw new Error("invalid audit range");
                for (const row of db?.listAudit({ kind: values.kind, since, limit }) ?? []) {
                    console.log(`${new Date(row.at).toISOString()}  ${row.kind}  actor=${row.actor ?? "-"}  subject=${row.subject ?? "-"}  ${row.detail ?? ""}`);
                }
            }
        }
        finally {
            db?.close();
        }
        return;
    }
    const port = Number(values.port ?? 8443);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new Error("invalid port");
    const server = new GatewayServer({
        port,
        host: values.host,
        dataDir,
        publicIp: values["public-ip"],
        updatePublicKey: values["update-public-key"],
    });
    let info;
    try {
        info = await server.start();
    }
    catch (error) {
        await server.close();
        throw error;
    }
    console.log(`
DSH Mobile APK distribution listening on ${values.host}:${info.port}
Gateway ID:       ${info.gatewayId}
SPKI Pin:         ${info.spkiFingerprint}
Admin (loopback): http://127.0.0.1:${info.adminPort}
Admin token:      ${info.adminToken}
Database:         ${resolve(dataDir, "gateway.sqlite")}
`);
    const shutdown = async () => {
        await server.close();
        process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
}
main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
