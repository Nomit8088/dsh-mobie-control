/**
 * Secret redaction and structured local JSONL audit logging (0600).
 * Never writes raw tokens, private keys, passwords, or screenshot image bytes.
 */
import { appendFile, chmod, mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
const SECRET_PATTERNS = [
    // Private key PEM blocks
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
    // GitHub tokens
    /\b(?:gh[opurs]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/gu,
    // OpenAI / Anthropic / DeepSeek / generic sk-* keys
    /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,})\b/gu,
    // Google API keys
    /\bAIza[0-9A-Za-z_-]{20,}\b/gu,
    // AWS access keys
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
    // Tailscale auth/API keys
    /\btskey-[a-z]+-[A-Za-z0-9_-]{12,}\b/giu,
    // Bearer / Basic authorization tokens
    /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{10,}/giu,
    // Key-value assignments for common secret fields (preserving field name)
    /(\b(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|bot[_-]?token|password|passwd|secret|private[_-]?key|cookie|x-api-key)\s*[:=]\s*["']?)([^\s"'&;,\r\n]{6,})/giu,
];
const MAX_AUDIT_VALUE_LENGTH = 512;
export function redactSecrets(input, extraSecrets = []) {
    if (!input)
        return input;
    let out = input;
    for (let i = 0; i < SECRET_PATTERNS.length; i += 1) {
        const pattern = SECRET_PATTERNS[i];
        if (i === SECRET_PATTERNS.length - 1) {
            out = out.replace(pattern, "$1[REDACTED]");
        }
        else {
            out = out.replace(pattern, "[REDACTED]");
        }
    }
    for (const secret of extraSecrets) {
        if (typeof secret === "string" && secret.length >= 8) {
            out = out.replaceAll(secret, "[REDACTED]");
        }
    }
    return out;
}
function sanitizeRecord(value, extraSecrets, depth = 0) {
    if (depth > 4)
        return "[TRUNCATED]";
    if (value === null || value === undefined)
        return value;
    if (typeof value === "boolean" || typeof value === "number")
        return value;
    if (typeof value === "string") {
        const clean = redactSecrets(value, extraSecrets);
        return clean.length > MAX_AUDIT_VALUE_LENGTH
            ? clean.slice(0, MAX_AUDIT_VALUE_LENGTH) + "...[truncated]"
            : clean;
    }
    if (Array.isArray(value)) {
        return value.slice(0, 20).map((item) => sanitizeRecord(item, extraSecrets, depth + 1));
    }
    if (typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            // Never log raw secrets, tickets, or image payloads.
            if (/^(?:ticket|authToken|token|secret|password|keyPem|jpegBase64|jpeg|text)$/i.test(k)) {
                out[k] = "[REDACTED]";
                continue;
            }
            out[k] = sanitizeRecord(v, extraSecrets, depth + 1);
        }
        return out;
    }
    return String(value);
}
export class AuditLogger {
    filePath;
    extraSecrets = new Set();
    recent = [];
    maxRecent;
    initPromise = null;
    writeChain = Promise.resolve();
    constructor(options = {}) {
        this.filePath = options.filePath ?? null;
        this.maxRecent = options.maxRecent ?? 200;
        for (const s of options.secrets ?? []) {
            if (s.length >= 8)
                this.extraSecrets.add(s);
        }
    }
    registerSecret(secret) {
        if (secret && secret.length >= 8) {
            this.extraSecrets.add(secret);
        }
    }
    getRecent() {
        return [...this.recent];
    }
    log(entry) {
        const secrets = [...this.extraSecrets];
        const record = {
            ts: new Date().toISOString(),
            event: entry.event,
            outcome: entry.outcome,
            actor: entry.actor ?? "daemon",
            ...(entry.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(entry.durationMs)) } : {}),
            ...(entry.summary !== undefined
                ? { summary: redactSecrets(entry.summary, secrets).slice(0, MAX_AUDIT_VALUE_LENGTH) }
                : {}),
            ...(entry.details !== undefined
                ? { details: sanitizeRecord(entry.details, secrets) }
                : {}),
        };
        this.recent.push(record);
        if (this.recent.length > this.maxRecent) {
            this.recent.shift();
        }
        if (this.filePath) {
            const line = JSON.stringify(record) + "\n";
            const target = this.filePath;
            this.writeChain = this.writeChain
                .then(() => this.ensureFile(target))
                .then(() => appendFile(target, line, { encoding: "utf8", mode: 0o600 }))
                .catch(() => {
                // Audit logging must not crash the daemon on transient disk error.
            });
        }
        return record;
    }
    async flush() {
        await this.writeChain;
    }
    ensureFile(target) {
        if (!this.initPromise) {
            this.initPromise = (async () => {
                await mkdir(dirname(target), { recursive: true, mode: 0o700 });
                const fh = await open(target, "a", 0o600);
                await fh.close();
                try {
                    await chmod(target, 0o600);
                }
                catch {
                    // Ignore chmod failure on noowners filesystems during tests.
                }
            })();
        }
        return this.initPromise;
    }
}
