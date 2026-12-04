#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { b64urlEncode, isPlatformBase64url } from "../../packages/mobile-protocol/lib/index.js";
import {
  createBotRuntimeServer, createDeepSeekSearchBackend, createPublicUrlReader, loadBotRuntimeConfig,
} from "../../packages/bot-runtime/lib/index.js";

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

function readGoogleOptions() {
  const {
    BOT_GOOGLE_CLIENT_ID: clientId,
    BOT_GOOGLE_CLIENT_SECRET_FILE: secretFile,
    BOT_GOOGLE_PUBLIC_ORIGIN: publicOrigin,
    BOT_GOOGLE_ENCRYPTION_KEY_FILE: encryptionKeyFile,
  } = process.env;
  if (!clientId && !secretFile && !publicOrigin && !encryptionKeyFile) return undefined;
  if (!clientId || !secretFile || !publicOrigin || !encryptionKeyFile) {
    throw new Error("Set all four BOT_GOOGLE_* settings to enable the Google connector");
  }
  const encodedKey = readFileSync(encryptionKeyFile, "utf8").trim();
  if (!isPlatformBase64url(encodedKey, 32)) throw new Error("BOT_GOOGLE_ENCRYPTION_KEY_FILE must hold a base64url-encoded 32-byte key");
  return { clientId, clientSecret: readFileSync(secretFile, "utf8").trim(), publicOrigin,
    encryptionKey: Buffer.from(encodedKey, "base64url") };
}

function readOfficeCliOptions() {
  const feishuBin = process.env.BOT_FEISHU_CLI;
  const feishuAppId = process.env.BOT_FEISHU_APP_ID;
  const feishuSecretFile = process.env.BOT_FEISHU_APP_SECRET_FILE;
  const wecomBin = process.env.BOT_WECOM_CLI;
  const feishuRequested = Boolean(feishuBin || feishuAppId || feishuSecretFile);
  if (feishuRequested && (!feishuBin || !feishuAppId || !feishuSecretFile)) {
    throw new Error("Set BOT_FEISHU_CLI, BOT_FEISHU_APP_ID and BOT_FEISHU_APP_SECRET_FILE together");
  }
  if (!feishuRequested && !wecomBin) return undefined;
  return {
    ...(feishuRequested ? { feishu: {
      bin: feishuBin,
      appId: feishuAppId,
      appSecret: readFileSync(feishuSecretFile, "utf8").trim(),
    } } : {}),
    ...(wecomBin ? { wecom: { bin: wecomBin } } : {}),
  };
}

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
  const nodeKeyPair = loadOrCreateNodeKeyPair(keyPath, autoInit);
  const runtime = createBotRuntimeServer({
    config,
    nodeKeyPair,
    defaultSearch,
    google: readGoogleOptions(),
    officeCli: readOfficeCliOptions(),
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
  process.stderr.write(
    `[bot-runtime] listening on ${listening.url} (nodeId=${config.nodeId}, keyFingerprint=${nodeKeyPair.fingerprint.slice(0, 16)}...)\n`,
  );
}

main().catch(error => {
  process.stderr.write(`[bot-runtime] fatal startup error: ${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exit(1);
});
