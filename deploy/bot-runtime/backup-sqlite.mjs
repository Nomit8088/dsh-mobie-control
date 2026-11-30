#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import * as nodeSqlite from "node:sqlite";
import { fileURLToPath } from "node:url";

const { DatabaseSync } = nodeSqlite;

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function escapeSqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * Takes a consistent online snapshot of a single SQLite database (safe under
 * active WAL writers), verifies `PRAGMA integrity_check === 'ok'`, and returns
 * snapshot metadata.
 */
async function snapshotSqliteDb(sourcePath, destinationPath) {
  if (!existsSync(sourcePath)) {
    throw new Error(`SQLite database not found: ${sourcePath}`);
  }
  rmSync(destinationPath, { force: true });

  const sourceDb = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    sourceDb.exec("PRAGMA busy_timeout = 5000;");
    if (typeof nodeSqlite.backup === "function") {
      await nodeSqlite.backup(sourceDb, destinationPath);
    } else {
      // Fallback: SQLite native transactional snapshot (consistent under live WAL writers)
      sourceDb.exec(`VACUUM INTO ${escapeSqlLiteral(destinationPath)};`);
    }
  } finally {
    sourceDb.close();
  }

  // Verify the produced snapshot independently in read-only mode
  const verifyDb = new DatabaseSync(destinationPath, { readOnly: true });
  let integrityResult = "unknown";
  try {
    const rows = verifyDb.prepare("PRAGMA integrity_check;").all();
    integrityResult = rows.map(r => r.integrity_check).join("; ");
    if (integrityResult !== "ok") {
      throw new Error(`integrity_check failed for ${basename(destinationPath)}: ${integrityResult}`);
    }
  } finally {
    verifyDb.close();
  }

  return {
    file: basename(destinationPath),
    sizeBytes: statSync(destinationPath).size,
    sha256: sha256File(destinationPath),
    integrityCheck: integrityResult,
  };
}

/**
 * Produces a consistent dual-database snapshot of `ledger.sqlite` and
 * `mastra.sqlite` under a timestamped/specified output directory along with a
 * checksum `manifest.json`.
 */
export async function backupBotRuntimeDatabases(options) {
  const dataDir = resolve(options.dataDir);
  const outputDir = resolve(options.outputDir);
  const ledgerPath = options.ledgerPath ? resolve(options.ledgerPath) : join(dataDir, "ledger.sqlite");
  const mastraPath = options.mastraPath ? resolve(options.mastraPath) : join(dataDir, "mastra.sqlite");
  const includeMastra = options.includeMastra ?? existsSync(mastraPath);

  mkdirSync(outputDir, { recursive: true });

  const entries = [];
  entries.push(await snapshotSqliteDb(ledgerPath, join(outputDir, "ledger.sqlite")));
  if (includeMastra) {
    entries.push(await snapshotSqliteDb(mastraPath, join(outputDir, "mastra.sqlite")));
  }

  const manifest = {
    schemaVersion: 1,
    createdAt: new Date(options.now ?? Date.now()).toISOString(),
    nodeVersion: process.version,
    databases: entries,
  };
  const manifestPath = join(outputDir, "manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

  return { outputDir, manifestPath, manifest };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--data-dir" && argv[i + 1]) {
      args.dataDir = argv[++i];
    } else if (flag === "--output-dir" && argv[i + 1]) {
      args.outputDir = argv[++i];
    } else if (flag === "--ledger" && argv[i + 1]) {
      args.ledgerPath = argv[++i];
    } else if (flag === "--mastra" && argv[i + 1]) {
      args.mastraPath = argv[++i];
    } else if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.dataDir || !args.outputDir) {
    process.stdout.write(
      "Usage: node deploy/bot-runtime/backup-sqlite.mjs --data-dir <dir> --output-dir <dir> [--ledger <path>] [--mastra <path>]\n",
    );
    process.exit(args.help ? 0 : 1);
  }
  backupBotRuntimeDatabases(args)
    .then(result => {
      process.stdout.write(`${JSON.stringify(result.manifest, null, 2)}\n`);
    })
    .catch(error => {
      process.stderr.write(`Backup failed: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
