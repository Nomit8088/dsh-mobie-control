/**
 * Configuration loader and strict validator for @dsh-mobile/mac-computer-daemon.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pickTailnetIpv4 } from "./tls.ts";
import type { BlockedAppRule } from "./types.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_DATA_DIR = join(homedir(), ".cetus-computer-daemon");
export const DEFAULT_HELPER_APP_PATH = join(PACKAGE_ROOT, "build", "CetusComputerHelper.app");
export const DEFAULT_REVERSE_BRIDGE_URL = "ws://127.0.0.1:8789/internal/computer/v1";
export const DEFAULT_STREAM_PORT = 18790;
export const MAX_UNIX_SOCKET_PATH_BYTES = 100; // macOS sockaddr_un.sun_path is 104 bytes incl. NUL

const SETTINGS_SENSITIVE_TITLE_PATTERNS: readonly RegExp[] = [
  /privacy|security|passwords?|touch\s*id|filevault|login\s*items|users?\s*&?\s*groups?/iu,
  /隐私|安全|密码|触控\s*id|文件保险箱|登录项|用户与群组|钥匙串/u,
];

/** Default built-in sensitive application blacklist (docs/bot/mac-computer.md §4.2). */
export const DEFAULT_BLOCKED_APP_RULES: readonly BlockedAppRule[] = [
  { bundleIdPrefix: "com.apple.keychainaccess", reason: "Keychain Access is protected" },
  { bundleIdPrefix: "com.apple.Passwords", reason: "Apple Passwords is protected" },
  { bundleIdPrefix: "com.1password.", reason: "1Password is protected" },
  { bundleIdPrefix: "com.agilebits.", reason: "1Password (AgileBits) is protected" },
  { bundleIdPrefix: "com.bitwarden.", reason: "Bitwarden is protected" },
  { bundleIdPrefix: "com.lastpass.", reason: "LastPass is protected" },
  { bundleIdPrefix: "com.dashlane.", reason: "Dashlane is protected" },
  { bundleIdPrefix: "org.keepassxc.keepassxc", reason: "KeePassXC is protected" },
  {
    bundleIdPrefix: "com.apple.systempreferences",
    titlePatterns: SETTINGS_SENSITIVE_TITLE_PATTERNS,
    reason: "System Settings Privacy/Security/Passwords panel is protected",
  },
  {
    bundleIdPrefix: "com.apple.Settings",
    titlePatterns: SETTINGS_SENSITIVE_TITLE_PATTERNS,
    reason: "System Settings Privacy/Security/Passwords panel is protected",
  },
];

export interface DaemonConfigInput {
  readonly dataDir?: string;
  readonly socketPath?: string;
  readonly helperAppPath?: string;
  readonly authTokenFile?: string;
  readonly authToken?: string;
  readonly reverseBridgeUrl?: string;
  readonly streamBindHost?: string;
  readonly streamPort?: number;
  readonly tlsCertPath?: string;
  readonly tlsKeyPath?: string;
  readonly tlsMetaPath?: string;
  readonly auditLogPath?: string;
  readonly preventSleep?: boolean;
  readonly execEnabled?: boolean;
  readonly display?: {
    readonly primaryWidth?: number;
    readonly primaryHeight?: number;
    readonly botWidth?: number;
    readonly botHeight?: number;
  };
  readonly stream?: {
    readonly watchFps?: number;
    readonly watchQuality?: number;
    readonly takeoverFps?: number;
    readonly takeoverQuality?: number;
    readonly maxFrameBytes?: number;
    readonly authTimeoutMs?: number;
  };
  readonly control?: {
    readonly hidYieldSeconds?: number;
    readonly hidWaitTimeoutMs?: number;
    readonly ticketTtlMs?: number;
    readonly bridgeDisconnectGraceMs?: number;
  };
  readonly exec?: {
    readonly defaultTimeoutMs?: number;
    readonly maxTimeoutMs?: number;
    readonly maxOutputBytes?: number;
  };
  readonly extraBlockedBundleIds?: readonly string[];
  /** Test-only injection of local Tailscale IPv4 candidates. */
  readonly availableTailnetIpv4?: readonly string[];
}

export interface DaemonConfig {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly helperAppPath: string;
  readonly authTokenFile: string;
  readonly authToken: string;
  readonly reverseBridgeUrl: string;
  readonly streamBindHost: string;
  readonly streamPort: number;
  readonly tlsCertPath: string;
  readonly tlsKeyPath: string;
  readonly tlsMetaPath: string;
  readonly auditLogPath: string;
  readonly preventSleep: boolean;
  readonly execEnabled: boolean;
  readonly display: {
    readonly primaryWidth: number;
    readonly primaryHeight: number;
    readonly botWidth: number;
    readonly botHeight: number;
  };
  readonly stream: {
    readonly watchFps: number;
    readonly watchQuality: number;
    readonly takeoverFps: number;
    readonly takeoverQuality: number;
    readonly maxFrameBytes: number;
    readonly authTimeoutMs: number;
  };
  readonly control: {
    readonly hidYieldSeconds: number;
    readonly hidWaitTimeoutMs: number;
    readonly ticketTtlMs: number;
    readonly bridgeDisconnectGraceMs: number;
  };
  readonly exec: {
    readonly defaultTimeoutMs: number;
    readonly maxTimeoutMs: number;
    readonly maxOutputBytes: number;
  };
  readonly blockedAppRules: readonly BlockedAppRule[];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Ensure the reverse bridge URL strictly points to local loopback only. */
export function validateLoopbackWsUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`invalid reverseBridgeUrl: "${rawUrl}"`);
  }
  if (parsed.protocol !== "ws:") {
    throw new Error(`reverseBridgeUrl must use ws:// loopback transport, got "${parsed.protocol}"`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`reverseBridgeUrl must bind loopback (127.0.0.1 / ::1 / localhost), got "${parsed.hostname}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("reverseBridgeUrl must not embed credentials in URL");
  }
  return parsed.toString();
}

/** Validate 256-bit shared secret (>= 32 bytes entropy: >= 43 base64url chars or >= 64 hex chars). */
export function validateSharedSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length < 43) {
    throw new Error("shared auth token must have at least 256-bit entropy (>= 43 chars base64url or >= 64 hex chars)");
  }
  if (/\s/.test(trimmed)) {
    throw new Error("shared auth token must not contain whitespace");
  }
  return trimmed;
}

/** Generate a 256-bit secret file (mode 0600) if missing, or read and validate the existing one. */
export async function ensureAuthTokenFile(filePath: string): Promise<string> {
  try {
    const existing = await readFile(filePath, "utf8");
    return validateSharedSecret(existing);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  await writeFile(filePath, token + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    await chmod(filePath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX owners.
  }
  return token;
}

function validatePort(port: number, allowZero = false): number {
  if (!Number.isInteger(port) || port > 65535 || (allowZero ? port < 0 : port < 1024)) {
    throw new Error(`invalid port: ${port} (expected ${allowZero ? "0 or 1024..65535" : "1024..65535"})`);
  }
  if (port > 0 && port < 1024) {
    throw new Error(`privileged port ${port} (< 1024) is not allowed`);
  }
  return port;
}

function validatePositiveInt(value: number, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer in [${min}, ${max}], got ${value}`);
  }
  return value;
}

export async function resolveDaemonConfig(input: DaemonConfigInput = {}): Promise<DaemonConfig> {
  const dataDir = resolve(input.dataDir ?? process.env.CETUS_COMPUTER_DATA_DIR ?? DEFAULT_DATA_DIR);
  const socketPath = resolve(input.socketPath ?? process.env.CETUS_COMPUTER_SOCKET_PATH ?? join(dataDir, "helper.sock"));
  if (Buffer.byteLength(socketPath, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES) {
    throw new Error(`socketPath exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} UTF-8 bytes (macOS sun_path limit): ${socketPath}`);
  }

  const helperAppPath = resolve(
    input.helperAppPath ?? process.env.CETUS_COMPUTER_HELPER_APP ?? DEFAULT_HELPER_APP_PATH,
  );

  const authTokenFile = resolve(
    input.authTokenFile ?? process.env.CETUS_COMPUTER_AUTH_TOKEN_FILE ?? join(dataDir, "auth.token"),
  );
  const authToken = input.authToken !== undefined
    ? validateSharedSecret(input.authToken)
    : validateSharedSecret(await readFile(authTokenFile, "utf8"));

  const reverseBridgeUrl = validateLoopbackWsUrl(
    input.reverseBridgeUrl ?? process.env.CETUS_COMPUTER_BRIDGE_URL ?? DEFAULT_REVERSE_BRIDGE_URL,
  );

  const streamBindHost = pickTailnetIpv4(
    input.streamBindHost ?? process.env.CETUS_COMPUTER_STREAM_HOST,
    input.availableTailnetIpv4,
  );

  const rawPort = input.streamPort
    ?? (process.env.CETUS_COMPUTER_STREAM_PORT ? Number(process.env.CETUS_COMPUTER_STREAM_PORT) : DEFAULT_STREAM_PORT);
  const streamPort = validatePort(rawPort, true);

  const tlsDir = join(dataDir, "tls");
  const tlsCertPath = resolve(input.tlsCertPath ?? join(tlsDir, "stream.cert.pem"));
  const tlsKeyPath = resolve(input.tlsKeyPath ?? join(tlsDir, "stream.key.pem"));
  const tlsMetaPath = resolve(input.tlsMetaPath ?? join(tlsDir, "stream.meta.json"));
  const auditLogPath = resolve(input.auditLogPath ?? join(dataDir, "audit.jsonl"));

  const primaryWidth = validatePositiveInt(input.display?.primaryWidth ?? 1920, "display.primaryWidth", 800, 7680);
  const primaryHeight = validatePositiveInt(input.display?.primaryHeight ?? 1080, "display.primaryHeight", 600, 4320);
  const botWidth = validatePositiveInt(input.display?.botWidth ?? 1280, "display.botWidth", 640, 3840);
  const botHeight = validatePositiveInt(input.display?.botHeight ?? 800, "display.botHeight", 480, 2400);

  const watchFps = validatePositiveInt(input.stream?.watchFps ?? 4, "stream.watchFps", 1, 6);
  const takeoverFps = validatePositiveInt(input.stream?.takeoverFps ?? 10, "stream.takeoverFps", 4, 15);
  const watchQuality = Math.min(0.95, Math.max(0.25, input.stream?.watchQuality ?? 0.58));
  const takeoverQuality = Math.min(0.95, Math.max(0.25, input.stream?.takeoverQuality ?? 0.65));
  const maxFrameBytes = validatePositiveInt(input.stream?.maxFrameBytes ?? 1_572_864, "stream.maxFrameBytes", 65_536, 4_194_304);
  const authTimeoutMs = validatePositiveInt(input.stream?.authTimeoutMs ?? 5_000, "stream.authTimeoutMs", 500, 30_000);

  const hidYieldSeconds = Math.max(0.5, Math.min(30, input.control?.hidYieldSeconds ?? 3));
  const hidWaitTimeoutMs = validatePositiveInt(input.control?.hidWaitTimeoutMs ?? 15_000, "control.hidWaitTimeoutMs", 1_000, 60_000);
  const ticketTtlMs = validatePositiveInt(input.control?.ticketTtlMs ?? 30_000, "control.ticketTtlMs", 5_000, 120_000);
  const bridgeDisconnectGraceMs = validatePositiveInt(
    input.control?.bridgeDisconnectGraceMs ?? 15_000,
    "control.bridgeDisconnectGraceMs",
    1_000,
    60_000,
  );

  const maxTimeoutMs = validatePositiveInt(input.exec?.maxTimeoutMs ?? 120_000, "exec.maxTimeoutMs", 1_000, 120_000);
  const defaultTimeoutMs = validatePositiveInt(
    Math.min(input.exec?.defaultTimeoutMs ?? 30_000, maxTimeoutMs),
    "exec.defaultTimeoutMs",
    1_000,
    maxTimeoutMs,
  );
  const maxOutputBytes = validatePositiveInt(input.exec?.maxOutputBytes ?? 32_768, "exec.maxOutputBytes", 1_024, 32_768);

  const extraRules: BlockedAppRule[] = (input.extraBlockedBundleIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .map((bundleIdPrefix) => ({
      bundleIdPrefix,
      reason: `Configured sensitive application "${bundleIdPrefix}" is protected`,
    }));

  return {
    dataDir,
    socketPath,
    helperAppPath,
    authTokenFile,
    authToken,
    reverseBridgeUrl,
    streamBindHost,
    streamPort,
    tlsCertPath,
    tlsKeyPath,
    tlsMetaPath,
    auditLogPath,
    preventSleep: input.preventSleep ?? false,
    execEnabled: input.execEnabled ?? true,
    display: { primaryWidth, primaryHeight, botWidth, botHeight },
    stream: { watchFps, watchQuality, takeoverFps, takeoverQuality, maxFrameBytes, authTimeoutMs },
    control: { hidYieldSeconds, hidWaitTimeoutMs, ticketTtlMs, bridgeDisconnectGraceMs },
    exec: { defaultTimeoutMs, maxTimeoutMs, maxOutputBytes },
    blockedAppRules: [...DEFAULT_BLOCKED_APP_RULES, ...extraRules],
  };
}

export async function loadDaemonConfigFromFile(filePath: string): Promise<DaemonConfig> {
  const raw = await readFile(filePath, "utf8");
  const parsed = JSON.parse(raw) as DaemonConfigInput;
  return resolveDaemonConfig(parsed);
}
