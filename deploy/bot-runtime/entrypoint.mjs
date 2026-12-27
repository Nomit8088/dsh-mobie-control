#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { b64urlEncode, isPlatformBase64url } from "../../packages/mobile-protocol/lib/index.js";
import {
  createBotRuntimeServer, createDeepSeekSearchBackend, createPublicUrlReader, loadBotRuntimeConfig, startBotModelConfigPolling,
} from "../../packages/bot-runtime/lib/index.js";
import { validateKnowledgeConfig } from "../../packages/bot-runtime/lib/knowledge-service.js";
import { createNotionUpstream } from "../../packages/bot-runtime/lib/notion-api.js";
import { holdRestoreGuard } from "./restore-point.mjs";

function loadOrCreateNodeKeyPair(keyPath, autoInit) {
  let privateKey;
  if (existsSync(keyPath)) {
    const pem = readFileSync(keyPath, "utf8");
    privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error(`BOT_NODE_KEY_PATH (${keyPath}) must contain an Ed25519 PKCS#8 PEM private key`);
    }
  } else if (autoInit) {
    mkdirSync(dirname(keyPath), { recursive: true });
    const generated = generateKeyPairSync("ed25519");
    privateKey = generated.privateKey;
    const pem = privateKey.export({ format: "pem", type: "pkcs8" });
    writeFileSync(keyPath, pem, { mode: 0o600, flag: "wx" });
    process.stderr.write(`[bot-runtime] generated new Ed25519 node key at ${keyPath}\n`);
  } else {
    throw new Error(
      `Node Ed25519 key not found at ${keyPath}. Pre-generate an Ed25519 PKCS#8 key or set BOT_AUTO_INIT_KEY=1.`,
    );
  }

  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  const publicKeyB64Url = b64urlEncode(rawPub);
  const fingerprint = createHash("sha256").update(rawPub).digest("hex");
  return { publicKeyB64Url, fingerprint, privateKey, publicKey };
}

function resolvePublicOrigin(config) {
  const explicit = (process.env.BOT_PUBLIC_ORIGIN || process.env.BOT_GOOGLE_PUBLIC_ORIGIN || "").trim();
  if (explicit) return explicit;
  if (config.publicEndpoint) {
    try {
      const parsed = new URL(config.publicEndpoint);
      if (parsed.protocol === "wss:" || parsed.protocol === "https:") {
        return `https://${parsed.host}`;
      }
    } catch { /* fall through */ }
  }
  return undefined;
}

function loadOrCreateConnectorEncryptionKey(dataDir) {
  const explicitPath = process.env.BOT_CONNECTOR_ENCRYPTION_KEY_FILE || process.env.BOT_GOOGLE_ENCRYPTION_KEY_FILE;
  if (explicitPath) {
    const encodedKey = readFileSync(explicitPath, "utf8").trim();
    if (!isPlatformBase64url(encodedKey, 32)) {
      throw new Error(`${explicitPath} must hold an unpadded base64url-encoded 32-byte key`);
    }
    return Buffer.from(encodedKey, "base64url");
  }
  const autoPath = join(dataDir, "connector-master.key");
  if (existsSync(autoPath)) {
    const encodedKey = readFileSync(autoPath, "utf8").trim();
    if (!isPlatformBase64url(encodedKey, 32)) {
      throw new Error(`Invalid auto-generated connector master key at ${autoPath}`);
    }
    return Buffer.from(encodedKey, "base64url");
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  writeFileSync(autoPath, `${b64urlEncode(key)}\n`, { mode: 0o600, flag: "wx" });
  process.stderr.write(`[bot-runtime] generated connector encryption key at ${autoPath}\n`);
  return key;
}

function readGoogleOptions(publicOrigin, connectorKey) {
  const {
    BOT_GOOGLE_CLIENT_ID: clientId,
    BOT_GOOGLE_CLIENT_SECRET_FILE: secretFile,
    BOT_GOOGLE_PUBLIC_ORIGIN: googleOrigin,
    BOT_GOOGLE_ENCRYPTION_KEY_FILE: googleKeyFile,
  } = process.env;
  const anyExplicit = Boolean(clientId || secretFile || googleOrigin || googleKeyFile);
  if (!anyExplicit) return undefined;
  const resolvedOrigin = (googleOrigin || publicOrigin || "").trim();
  if (!clientId || !secretFile || !resolvedOrigin) {
    throw new Error("Set BOT_GOOGLE_CLIENT_ID, BOT_GOOGLE_CLIENT_SECRET_FILE, and BOT_PUBLIC_ORIGIN (or BOT_GOOGLE_PUBLIC_ORIGIN) to enable Google");
  }
  const key = googleKeyFile
    ? (() => {
        const encoded = readFileSync(googleKeyFile, "utf8").trim();
        if (!isPlatformBase64url(encoded, 32)) {
          throw new Error("BOT_GOOGLE_ENCRYPTION_KEY_FILE must hold a base64url-encoded 32-byte key");
        }
        return Buffer.from(encoded, "base64url");
      })()
    : connectorKey;
  return {
    clientId,
    clientSecret: readFileSync(secretFile, "utf8").trim(),
    publicOrigin: resolvedOrigin,
    encryptionKey: key,
  };
}

function readNotionUpstream(config, publicOrigin) {
  const secretFile = process.env.BOT_NOTION_CLIENT_SECRET_FILE?.trim();
  if (!secretFile || config.spaces?.enabled !== true) return undefined;
  const knowledge = validateKnowledgeConfig(config.spaces.knowledge);
  if (!knowledge?.enabled || !knowledge.notion) return undefined;
  return createNotionUpstream(knowledge.notion, readFileSync(secretFile, "utf8").trim(), publicOrigin);
}

function detectCliBinary(envName, candidates) {
  const configured = process.env[envName];
  if (configured === "0" || configured === "false") return undefined;
  if (configured && configured.trim().length > 0) return configured.trim();
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function readCliOptions() {
  const githubBin = detectCliBinary("BOT_GITHUB_CLI", ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh"]);
  const feishuBin = detectCliBinary("BOT_FEISHU_CLI", ["/usr/local/bin/lark-cli", "/usr/bin/lark-cli", "/opt/homebrew/bin/lark-cli"]);
  const feishuAppId = process.env.BOT_FEISHU_APP_ID?.trim() || undefined;
  const feishuSecretFile = process.env.BOT_FEISHU_APP_SECRET_FILE?.trim() || undefined;
  const feishuScopes = process.env.BOT_FEISHU_SCOPES?.trim() || undefined;
  const wecomBin = detectCliBinary("BOT_WECOM_CLI", ["/usr/local/bin/wecom-cli", "/usr/bin/wecom-cli", "/opt/homebrew/bin/wecom-cli"]);

  const feishuAppPartial = Boolean(feishuAppId) !== Boolean(feishuSecretFile);
  if (feishuAppPartial) {
    throw new Error("Set BOT_FEISHU_APP_ID and BOT_FEISHU_APP_SECRET_FILE together");
  }
  if ((feishuAppId || feishuSecretFile) && !feishuBin) {
    throw new Error("BOT_FEISHU_APP_ID / BOT_FEISHU_APP_SECRET_FILE require lark-cli (set BOT_FEISHU_CLI or install /usr/local/bin/lark-cli)");
  }

  if (!githubBin && !feishuBin && !wecomBin) return undefined;
  return {
    ...(githubBin ? { github: { bin: githubBin } } : {}),
    ...(feishuBin ? { feishu: {
      bin: feishuBin,
      ...(feishuAppId && feishuSecretFile ? {
        appId: feishuAppId,
        appSecret: readFileSync(feishuSecretFile, "utf8").trim(),
      } : {}),
      ...(feishuScopes ? { scopes: feishuScopes } : {}),
    } } : {}),
    ...(wecomBin ? { wecom: { bin: wecomBin } } : {}),
  };
}

function readMcpOptions(publicOrigin, connectorKey) {
  if (process.env.BOT_MCP_DISABLED === "1" || process.env.BOT_MCP_DISABLED === "true") return undefined;
  const maxServersRaw = process.env.BOT_MCP_MAX_SERVERS;
  const maxServers = maxServersRaw ? Number(maxServersRaw) : undefined;
  return {
    encryptionKey: connectorKey,
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(Number.isInteger(maxServers) && maxServers > 0 ? { maxServers } : {}),
  };
}

function readMailOptions(connectorKey) {
  if (process.env.BOT_MAIL_DISABLED === "1" || process.env.BOT_MAIL_DISABLED === "true") return undefined;
  return {
    encryptionKey: connectorKey,
  };
}

/** Held until the process exits; a module-level reference keeps the lock connection from being collected. */
let restoreGuard;

async function main() {
  const configPath = process.env.BOT_CONFIG_PATH || "/etc/cetus-bot/bots.json";
  const keyPath = process.env.BOT_NODE_KEY_PATH || "/etc/cetus-bot/node-ed25519.pem";
  const autoInit = process.env.BOT_AUTO_INIT_KEY === "1";

  const baseConfig = loadBotRuntimeConfig(configPath);
  const config = {
    ...baseConfig,
    ...(process.env.BOT_DATA_DIR ? { dataDir: process.env.BOT_DATA_DIR } : {}),
    ...(process.env.BOT_LISTEN_HOST ? { listenHost: process.env.BOT_LISTEN_HOST } : {}),
    ...(process.env.BOT_LISTEN_PORT ? { listenPort: Number(process.env.BOT_LISTEN_PORT) } : {}),
  };

  // Refuse to open (or auto-create keys in) a data directory whose restore has not completed, and keep the restore
  // lock shared for the life of this process so no restore can start underneath the runtime.
  restoreGuard = holdRestoreGuard(config.dataDir);

  const searchKeyFile = process.env.BOT_DEEPSEEK_SEARCH_API_KEY_FILE;
  const searchKey = searchKeyFile ? readFileSync(searchKeyFile, "utf8") : process.env.DEEPSEEK_API_KEY;
  const defaultSearch = {
    ...(searchKey ? { backend: createDeepSeekSearchBackend({
      apiKey: searchKey,
      ...(process.env.BOT_DEEPSEEK_SEARCH_BASE_URL ? { baseUrl: process.env.BOT_DEEPSEEK_SEARCH_BASE_URL } : {}),
    }) } : {}),
    fetchReader: createPublicUrlReader({
      allowedDomains: config.browser?.allowedDomains,
      blockedDomains: config.browser?.blockedDomains,
      excludedOrigins: [config.platformOrigin, config.publicEndpoint].filter(Boolean),
    }),
  };

  const publicOrigin = resolvePublicOrigin(config);
  const connectorKey = loadOrCreateConnectorEncryptionKey(config.dataDir);
  const nodeKeyPair = loadOrCreateNodeKeyPair(keyPath, autoInit);
  const googleOptions = readGoogleOptions(publicOrigin, connectorKey);
  const notionUpstream = readNotionUpstream(config, publicOrigin);
  const cliOptions = readCliOptions();
  const mcpOptions = readMcpOptions(publicOrigin, connectorKey);
  const mailOptions = readMailOptions(connectorKey);
  const runtime = createBotRuntimeServer({
    reviewConfigPath: join(dirname(configPath), "review.json"),
    upgradeGateFile: process.env.BOT_UPGRADE_GATE_FILE,
    onServing: catalog => startBotModelConfigPolling(configPath, catalog, {
      nodeId: config.nodeId,
      platformId: config.platformId,
      onError(stage) {
        const message = stage === "read" ? "could not read the config file" : "invalid config identity, JSON or models list";
        process.stderr.write(`[bot-runtime] model config reload skipped (${message})\n`);
      },
    }),
    config,
    nodeKeyPair,
    defaultSearch,
    google: googleOptions,
    ...(notionUpstream ? { knowledgeService: { notionUpstream } } : {}),
    cli: cliOptions,
    mcp: mcpOptions,
    mail: mailOptions,
    connectorEncryptionKey: connectorKey,
    platformSync: {
      enabled: true,
      autoStart: true,
      runtimeVersion: process.env.BOT_RUNTIME_VERSION || undefined,
      ...(process.env.BOT_GATEWAY_LOOPBACK_URL
        ? { gatewayLoopbackUrl: process.env.BOT_GATEWAY_LOOPBACK_URL }
        : {}),
      onSyncError(error, phase) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[bot-runtime] sync error (${phase}): ${message}\n`);
      },
      onNotificationError(error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[bot-runtime] notification error: ${message}\n`);
      },
    },
  });
  // Scrub computer bridge shared secret env var after resolution so child CLIs/Chromium never inherit it.
  if (config.computer?.enabled && config.computer.authTokenEnv) {
    delete process.env[config.computer.authTokenEnv.trim()];
  }

  let shuttingDown = false;
  const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`[bot-runtime] received ${signal}, shutting down gracefully...\n`);
    try {
      await runtime.stop();
      process.exit(0);
    } catch (error) {
      process.stderr.write(`[bot-runtime] shutdown error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  const listening = await runtime.start();
  const enabledConnectors = [
    ...(cliOptions?.github ? ["github"] : []),
    ...(googleOptions ? ["google"] : []),
    ...(notionUpstream ? ["notion"] : []),
    ...(cliOptions?.feishu ? ["feishu"] : []),
    ...(cliOptions?.wecom ? ["wecom"] : []),
    ...(mailOptions ? ["qq-mail"] : []),
    ...(mcpOptions ? ["mcp"] : []),
  ];
  const computerBridgeInfo = runtime.computerBridge
    ? `${runtime.computerBridge.host}:${runtime.computerBridge.port}`
    : "off";
  process.stderr.write(
    `[bot-runtime] listening on ${listening.url} (nodeId=${config.nodeId}, keyFingerprint=${nodeKeyPair.fingerprint.slice(0, 16)}..., connectors=${enabledConnectors.join(",") || "none"}, computerBridge=${computerBridgeInfo})\n`,
  );
}

main().catch(error => {
  process.stderr.write(`[bot-runtime] fatal startup error: ${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exit(1);
});
