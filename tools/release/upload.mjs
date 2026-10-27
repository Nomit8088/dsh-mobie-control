#!/usr/bin/env node
/**
 * Upload/activate a signed APK update through the gateway's LOOPBACK admin
 * surface (`/admin/updates*`, docs/shared/protocol.md §15).
 *
 *   node tools/release/upload.mjs --apk <file.apk> [--manifest <path>]
 *        [--admin-url http://127.0.0.1:8444]
 *        [--token <tok> | --token-file <path> | --data-dir <dir>]
 *        [--public-key <b64url>] [--allow-downgrade] [--overwrite]
 *        [--stage-only] [--status] [--deactivate] [--remove <name>]
 *        [--json] [--quiet] [--help]
 *
 * Why this exists instead of the old `scp` of two files into the publish dir:
 * the publish directory is the *trust input* of the update channel, and the
 * manifest is what every phone will download and verify. Writing it by hand
 * meant no version check, no integrity check against the artifact actually on
 * the server, and no record of who activated what. The admin surface does those
 * three things server-side; this tool is only the client.
 *
 * The admin surface binds 127.0.0.1 by default, so the clean story for a remote
 * gateway is an ssh local-forward, run BY A HUMAN (this tool deliberately does
 * not embed an ssh client — a tunnel implementation that is never exercised in
 * CI is exactly the sort of unexercised branch that silently rots):
 *
 *   ssh -L 8444:127.0.0.1:8444 <user>@<gateway> -N
 *
 * Security note: the gateway is NOT trusted for update authenticity. The
 * signature is made offline and verified on the phone against a compiled-in
 * public key. This tool re-verifies locally FIRST so an unsigned/expired/
 * mismatched manifest is refused before 89 MB is pushed over the wire.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Relative import into the protocol SOURCE, matching how publish.mjs reaches
// packages/* (Node 24 strips the types) — one source of truth for the pinned
// release public key instead of a hand-copied constant that can drift.
import { UPDATE_SIGNING_PUBLIC_KEY } from "../../packages/mobile-protocol/src/update.ts";
import { hashFile, verifyManifestText } from "./publish.mjs";

const MANIFEST_FILE = "manifest";
/** Must accept exactly what the public route accepts, or "uploaded" means "404". */
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** 7 days: shorter than this and a phone that checks weekly can miss the window. */
const EXPIRY_WARN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A refusal this tool decided on, as opposed to a bug. `code` uses the server's
 * own vocabulary (`not-newer`, `signature`, ...) so the same string appears
 * whether the precheck or the gateway rejected it.
 */
export class CliError extends Error {
  constructor(code, message, exitCode = 1, detail) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
    this.detail = detail;
  }
}

/** GET/POST over loopback admin HTTP. Non-2xx becomes a CliError carrying the code. */
class AdminClient {
  constructor(baseUrl, token, { quiet = false, stderr = () => {} } = {}) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.quiet = quiet;
    this.stderr = stderr;
  }

  url(pathAndQuery) {
    return new URL(pathAndQuery, this.baseUrl);
  }

  async json(pathAndQuery) {
    const response = await this.request(pathAndQuery, { method: "GET" });
    return this.body(response, pathAndQuery);
  }

  /**
   * Stream `filePath` as the request body.
   *
   * `fetch` is not used here on purpose: a streamed request body requires the
   * non-standard `duplex: "half"` option and gives no useful backpressure story
   * for an 89 MB upload. Raw http.request + Content-Length + pipe is the boring
   * thing that works, and it lets the progress counter observe the real bytes
   * leaving the file.
   */
  async upload(pathAndQuery, filePath) {
    const { size } = await stat(filePath);
    const response = await this.request(pathAndQuery, {
      method: "POST",
      headers: { "Content-Length": String(size) },
      fromFile: filePath,
      total: size,
    });
    return this.body(response, pathAndQuery);
  }

  async raw(pathAndQuery, { method = "POST", body, headers = {} } = {}) {
    const response = await this.request(pathAndQuery, { method, body, headers });
    return this.body(response, pathAndQuery);
  }

  body(response, pathAndQuery) {
    const payload = response.text.length > 0 ? safeJson(response.text) : null;
    if (response.status >= 200 && response.status < 300) {
      if (payload === null) {
        throw new CliError("bad-response", `${pathAndQuery} 返回了非 JSON 响应 (HTTP ${response.status})`);
      }
      return payload;
    }
    const code = payload && typeof payload.error === "string" ? payload.error : "http-" + String(response.status);
    const message =
      payload && typeof payload.message === "string" && payload.message.length > 0
        ? payload.message
        : `HTTP ${response.status}`;
    throw new CliError(code, message, 4, { status: response.status, body: payload });
  }

  request(pathAndQuery, { method = "GET", headers = {}, body, fromFile, total } = {}) {
    const target = this.url(pathAndQuery);
    const transport = target.protocol === "https:" ? https : http;
    const options = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method,
      headers: {
        Authorization: "Bearer " + this.token,
        Accept: "application/json",
        ...headers,
      },
      // The admin listener is expected to be plain loopback HTTP; when someone
      // points --admin-url at a TLS front-end with a self-signed cert, refusing
      // it here would look like "the token is wrong". Only the operator's own
      // tunnel can be on the other end of that URL.
      rejectUnauthorized: false,
    };

    return new Promise((resolvePromise, reject) => {
      const req = transport.request(options, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolvePromise({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      });
      req.on("error", (error) => reject(new CliError("network", `无法连接 ${target.origin}: ${error.message}`, 4)));

      if (fromFile !== undefined) {
        const stream = createReadStream(fromFile);
        const progress = new Progress({ total, quiet: this.quiet, write: this.stderr });
        stream.on("data", (chunk) => progress.sent(chunk.length));
        stream.on("end", () => progress.finish());
        // A read error after headers are out cannot be retried by the server; the
        // only honest move is to abort the request so the gateway never sees a
        // short body it might treat as a complete artifact.
        stream.on("error", (error) => {
          req.destroy();
          reject(new CliError("read-failed", `读取 ${filePath} 失败: ${error.message}`, 1));
        });
        stream.pipe(req);
      } else if (body !== undefined) {
        req.end(body);
      } else {
        req.end();
      }
    });
  }
}

/**
 * Progress every 10%, written to stderr so `--json` on stdout stays machine
 * parseable. Percentages are derived from bytes handed to the socket: for an
 * upload larger than any socket buffer that tracks the transfer closely enough
 * for a human, and it never reports more progress than was actually read.
 */
class Progress {
  constructor({ total, quiet, write }) {
    this.total = total;
    this.quiet = quiet;
    this.write = write;
    this.seen = 0;
    this.lastMark = 0;
  }

  sent(count) {
    this.seen += count;
    if (this.quiet || this.total <= 0) return;
    const percent = Math.floor((this.seen / this.total) * 100);
    if (percent >= this.lastMark + 10) {
      this.lastMark = percent - (percent % 10);
      this.write(`  上传 ${String(this.lastMark)}%  (${mb(this.seen)} / ${mb(this.total)})\n`);
    }
  }

  finish() {
    if (this.quiet || this.total <= 0) return;
    this.lastMark = 100;
    this.write(`  上传 100%  (${mb(this.total)} / ${mb(this.total)})\n`);
  }
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1) + "MB";
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Usage mistakes get their own exit code so callers can tell "bad invocation" from "refused". */
export function usageError(message) {
  return new CliError("usage", message, 2);
}

export function parseArgs(argv) {
  const flags = new Set([
    "allow-downgrade",
    "overwrite",
    "stage-only",
    "status",
    "deactivate",
    "json",
    "quiet",
    "help",
  ]);
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) throw usageError("unexpected argument: " + token);
    const name = token.slice(2);
    if (flags.has(name)) {
      values[name] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw usageError("--" + name + " needs a value");
    values[name] = next;
    index += 1;
  }
  return values;
}

/** `--manifest` defaults to the `manifest` sitting next to the APK, as publish.mjs writes it. */
export function defaultManifestPath(apkPath) {
  return join(dirname(apkPath), MANIFEST_FILE);
}

/**
 * Token precedence: --token > DSH_GATEWAY_ADMIN_TOKEN > --token-file >
 * --data-dir/admin.token. Explicit flags beat the environment (a shell that
 * happens to export a token must not silently override `--token`); the
 * environment beats file discovery because exporting it is itself an explicit
 * act. `env` is injectable so tests never touch process.env.
 */
export function resolveToken(args, env = {}) {
  if (typeof args.token === "string" && args.token.length > 0) {
    return { token: args.token, source: "--token" };
  }
  const fromEnv = env.DSH_GATEWAY_ADMIN_TOKEN;
  if (typeof fromEnv === "string" && fromEnv.length > 0) {
    return { token: fromEnv.trim(), source: "DSH_GATEWAY_ADMIN_TOKEN" };
  }
  if (typeof args["token-file"] === "string") {
    return { tokenPath: resolve(args["token-file"]), source: "--token-file" };
  }
  if (typeof args["data-dir"] === "string") {
    return { tokenPath: join(resolve(args["data-dir"]), "admin.token"), source: "--data-dir" };
  }
  return { token: "", source: "none" };
}

async function loadToken(args, env) {
  const resolvedToken = resolveToken(args, env);
  if (resolvedToken.tokenPath) {
    let text;
    try {
      text = await readFile(resolvedToken.tokenPath, "utf8");
    } catch (error) {
      throw new CliError("token-missing", `读取管理令牌失败 (${resolvedToken.source}): ${resolvedToken.tokenPath}: ${error.message}`);
    }
    const value = text.trim();
    if (value.length === 0) {
      throw new CliError("token-missing", `管理令牌为空: ${resolvedToken.tokenPath}`);
    }
    return { token: value, source: resolvedToken.source };
  }
  if (!resolvedToken.token) {
    throw new CliError(
      "token-missing",
      "缺少管理令牌：用 --token / --token-file / --data-dir，或设置 DSH_GATEWAY_ADMIN_TOKEN",
    );
  }
  return resolvedToken;
}

function normalizeAdminUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw usageError("--admin-url 必须是 http(s) URL: " + value);
  }
  // A trailing slash would make `new URL("/admin/updates", base)` still correct,
  // but dropping it keeps printed URLs and query joins predictable.
  return url.href.replace(/\/+$/, "");
}

/**
 * The name to stage under, taken from the manifest's OWN `fileUrl`.
 *
 * This is the only name that can work: the gateway resolves `artifact-missing`
 * / `artifact-mismatch` against the artifact named by `fileUrl`, and the public
 * route serves `fileUrl`. Staging under the local APK's basename instead would
 * "succeed" and then fail activation whenever the two differ (e.g. a release
 * APK downloaded or renamed before upload).
 *
 * The contract requires `fileUrl` to name a SINGLE flat segment, so a nested
 * path (`/v1/updates/apk/sub/a.apk`) is refused here rather than after a full
 * upload: taking its basename would silently stage `a.apk`, which the gateway
 * then rejects as manifest-invalid. Checking the segment count, not just the
 * last segment, is what keeps this honest.
 */
function artifactNameFromManifest(body) {
  const fileUrl = typeof body.fileUrl === "string" ? body.fileUrl : "";
  const prefix = "/v1/updates/apk/";
  if (!fileUrl.startsWith(prefix)) {
    throw new CliError(
      "manifest-invalid",
      "manifest 的 fileUrl 必须指向公开路由 " + prefix + "<单段名>，实际为: " + fileUrl,
    );
  }
  const name = fileUrl.slice(prefix.length);
  if (!ARTIFACT_NAME.test(name) || name === MANIFEST_FILE) {
    throw new CliError(
      "invalid-artifact-name",
      "manifest 的 fileUrl 不是单个平面文件名（须匹配 ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ 且不能是 manifest）: " + fileUrl,
    );
  }
  return name;
}

/**
 * Re-verify the manifest with the SAME public key the app compiles in, before a
 * single byte is uploaded. publish.mjs already self-checks what it writes, but
 * the file may have been edited, re-encoded, or produced by an older tool — and
 * the phone compares against its own versionCode, not ours.
 */
async function verifyLocally({ manifestText, publicKeyB64url, now }) {
  const result = await verifyManifestText(manifestText, publicKeyB64url, { now });
  if (!result.ok) {
    throw new CliError(
      result.reason || "malformed",
      `本地验签失败 (${result.reason})：清单与 pin 的公钥不符，拒绝上传。` +
        (result.detail ? " " + result.detail : ""),
      3,
    );
  }
  return safeJson(manifestText);
}

/**
 * The live entry as the precheck needs it.
 *
 * `versionCode`/`versionName` are read from the FLAT fields the admin surface
 * provides, never from `body`: `body` is null whenever the manifest on disk is
 * malformed, and a precheck that silently degrades to "no live version" would
 * then wave through a downgrade (or a same-version renewal) it should refuse.
 */
function describeLive(live) {
  if (!live || typeof live !== "object") return null;
  const versionCode = Number.isSafeInteger(live.versionCode) ? live.versionCode : null;
  return {
    versionCode,
    // Only meaningful alongside a versionCode; otherwise there is nothing
    // comparable on the server and the caller must not treat it as "live".
    known: versionCode !== null,
    versionName: typeof live.versionName === "string" ? live.versionName : null,
    manifestSha256: typeof live.manifestSha256 === "string" ? live.manifestSha256 : null,
    mtime: Number.isFinite(live.mtime) ? live.mtime : null,
    verified: live.verification && live.verification.ok === true,
    verificationReason: live.verification && typeof live.verification.reason === "string" ? live.verification.reason : null,
    artifact: live.artifact && typeof live.artifact === "object" ? live.artifact : null,
  };
}

function findArtifact(status, name) {
  const list = Array.isArray(status.artifacts) ? status.artifacts : [];
  return list.find((entry) => entry && entry.name === name) || null;
}

/**
 * Ask the server for one artifact's authoritative sha256.
 *
 * `GET /admin/updates` cannot answer this: its `artifacts[]` has no hash, and
 * hashing every artifact on every preflight would cost seconds. The dedicated
 * endpoint hashes exactly the one file on demand, so a skip decision rests on a
 * real hash comparison instead of "same size therefore same bytes" — which is
 * wrong for any rebuilt APK that happens to land on the same byte count.
 *
 * A 404 is an ordinary answer ("not staged yet"), not an error.
 */
async function fetchServerArtifact(client, name) {
  try {
    return await client.json("/admin/updates/artifact?name=" + encodeURIComponent(name));
  } catch (error) {
    if (error instanceof CliError && (error.code === "artifact-not-found" || error.detail?.status === 404)) {
      return null;
    }
    throw error;
  }
}

/** Lines, not one string: the reporter writes line-by-line to whichever stream. */
function humanStatus(status) {
  const lines = [];
  lines.push("网关更新面状态");
  lines.push("  updatesDir   : " + (status.updatesDir || "(未配置)"));
  lines.push("  enabled      : " + String(status.enabled !== false));
  if (status.policy && typeof status.policy === "object") {
    lines.push("  publicKey    : " + (status.policy.publicKeyFingerprint || "(未知)"));
    lines.push("  verification : " + (status.policy.verification || "(未知)"));
  }
  const live = describeLive(status.live);
  if (!live) {
    lines.push("  live         : (未发布)");
  } else if (!live.known) {
    // Present but unusable: say so instead of printing a misleading version.
    lines.push(
      "  live         : 存在但无法解析 versionCode" +
        (live.verificationReason ? " (reason=" + live.verificationReason + ")" : ""),
    );
  } else {
    lines.push(
      "  live         : versionCode=" + String(live.versionCode) + " (" + (live.versionName || "?") + ")" +
        "  verified=" + String(live.verified) + (live.verificationReason ? " reason=" + live.verificationReason : ""),
    );
    lines.push("  live sha256  : " + (live.manifestSha256 || "(未知)"));
  }
  const artifacts = Array.isArray(status.artifacts) ? status.artifacts : [];
  lines.push("  artifacts    : " + String(artifacts.length) + " 个");
  for (const entry of artifacts) {
    lines.push(
      "    - " + entry.name + "  " + mb(entry.sizeBytes || 0) +
        (entry.isLive ? "  [live]" : "") + (entry.servable === false ? "  [不可服务]" : ""),
    );
  }
  const releases = Array.isArray(status.releases) ? status.releases : [];
  if (releases.length > 0) {
    lines.push("  releases     : " + String(releases.length) + " 条（最近 " + String(Math.min(releases.length, 5)) + " 条）");
    for (const release of releases.slice(0, 5)) {
      lines.push(
        "    - #" + String(release.id) + " v" + String(release.versionCode) + " " + String(release.artifact) +
          "  activated=" + String(release.activatedAt) + (release.deactivatedAt ? "  deactivated" : ""),
      );
    }
  }
  return lines;
}

/**
 * Exit code contract (documented in --help so CI can rely on it):
 *   0 success · 1 refused by this tool · 2 usage · 3 local verification failed
 *   4 gateway/transport rejected the request.
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? ((line) => process.stdout.write(line));
  const stderr = io.stderr ?? ((line) => process.stderr.write(line));
  const env = io.env ?? process.env;
  const args = parseArgs(argv);
  const say = (line) => {
    if (!args.quiet) stderr(line + "\n");
  };
  const emit = (line) => stdout(line + "\n");
  // JSON mode means "machine readable on stdout": every human line moves to stderr.
  const report = (payload, humanLines) => {
    if (args.json) emit(JSON.stringify(payload, null, 2));
    else if (!args.quiet) for (const line of humanLines) stderr(line + "\n");
  };

  if (args.help) {
    emit(
      "usage: node tools/release/upload.mjs --apk <file.apk> [--manifest <path>]\n" +
        "       [--admin-url http://127.0.0.1:8444]\n" +
        "       [--token <tok> | --token-file <path> | --data-dir <dir>]\n" +
        "       [--public-key <b64url>] [--allow-downgrade] [--overwrite]\n" +
        "       [--stage-only] [--status] [--deactivate] [--remove <name>]\n" +
        "       [--json] [--quiet] [--help]\n" +
        "\n" +
        "把已签名 APK + manifest 上传/激活到网关的 loopback 管理面 (/admin/updates*)。\n" +
        "管理面只监听 127.0.0.1:8444；跨机使用时先开隧道（本工具不实现 ssh）：\n" +
        "  ssh -L 8444:127.0.0.1:8444 <user>@<gateway> -N\n" +
        "\n" +
        "令牌来源优先级: --token > DSH_GATEWAY_ADMIN_TOKEN > --token-file > --data-dir/admin.token\n" +
        "exit codes: 0 成功 / 1 本工具拒绝 / 2 参数错误 / 3 本地验签失败 / 4 网关拒绝或网络失败\n",
    );
    return 0;
  }

  const adminUrl = normalizeAdminUrl(args["admin-url"] || "http://127.0.0.1:8444");
  const { token } = await loadToken(args, env);
  const client = new AdminClient(adminUrl, token, { quiet: Boolean(args.quiet), stderr });

  // The three pure-management verbs never need an APK or a manifest.
  if (args.status) {
    const status = await client.json("/admin/updates");
    report(status, humanStatus(status));
    return 0;
  }
  if (args.deactivate) {
    const result = await client.raw("/admin/updates/deactivate");
    report(result, [
      "已停用对外更新清单" + (result.removed ? "（已删除 manifest）" : "（原本就没有 manifest）"),
      "  previousVersionCode : " + String(result.previousVersionCode),
      "  公开路由现在返回 404 not-published",
    ]);
    return 0;
  }
  if (args.remove !== undefined) {
    if (typeof args.remove !== "string" || args.remove.length === 0) {
      throw usageError("--remove 需要一个 artifact 名称");
    }
    const result = await client.raw("/admin/updates/remove", {
      body: JSON.stringify({ artifact: args.remove }),
      headers: { "Content-Type": "application/json" },
    });
    report(result, ["已删除 artifact: " + result.artifact + "  (" + mb(result.sizeBytes || 0) + ")"]);
    return 0;
  }

  if (!args.apk) throw usageError("--apk is required");
  const apkPath = resolve(args.apk);
  let apkStat;
  try {
    apkStat = await stat(apkPath);
  } catch {
    throw new CliError("apk-missing", "APK not found: " + apkPath);
  }
  if (!apkStat.isFile()) throw new CliError("apk-missing", "APK 不是常规文件: " + apkPath);

  const manifestPath = resolve(args.manifest || defaultManifestPath(apkPath));
  let manifestText;
  try {
    manifestText = await readFile(manifestPath, "utf8");
  } catch (error) {
    throw new CliError("manifest-missing", "读取 manifest 失败: " + manifestPath + ": " + error.message);
  }
  const publicKeyB64url = args["public-key"] || UPDATE_SIGNING_PUBLIC_KEY;

  // 1) Local verification first: never spend 89 MB of uplink on a manifest the
  // phones (or the gateway) will refuse.
  const body = await verifyLocally({ manifestText, publicKeyB64url, now: Date.now() });
  say("本地验签通过: versionCode=" + String(body.versionCode) + " versionName=" + String(body.versionName));

  const artifactName = artifactNameFromManifest(body);
  const localSha256 = await hashFile(apkPath);
  const localSize = apkStat.size;
  if (body.sha256 !== localSha256) {
    throw new CliError(
      "artifact-mismatch",
      `manifest 的 sha256 (${body.sha256}) 与本地 APK (${localSha256}) 不一致，拒绝上传。` +
        "（先跑 tools/release/publish.mjs 重新生成清单）",
    );
  }
  if (body.sizeBytes !== localSize) {
    throw new CliError(
      "artifact-mismatch",
      `manifest 的 sizeBytes (${String(body.sizeBytes)}) 与本地 APK (${String(localSize)}) 不一致，拒绝上传。`,
    );
  }
  // The staged contents are the local APK, so its name is only informational —
  // but a mismatch usually means the wrong file was picked, which is worth
  // saying out loud rather than uploading bytes under a name they didn't have.
  if (basename(apkPath.replace(/\\/g, "/")) !== artifactName) {
    say("注意: 本地文件名为 " + basename(apkPath) + "，按清单 fileUrl 上传为 " + artifactName);
  }

  // 2) Precheck against the server BEFORE uploading anything.
  //
  // Only a live entry whose versionCode is actually KNOWN can be compared. If it
  // is present but unparseable (`body` null / malformed), fall through to the
  // gateway: it re-verifies on activate and will refuse with a precise reason,
  // whereas guessing here could either block a legitimate release or wave
  // through a downgrade.
  const status = await client.json("/admin/updates");
  const live = describeLive(status.live);
  const allowDowngrade = Boolean(args["allow-downgrade"]);
  if (live && live.known && live.versionCode >= body.versionCode && !allowDowngrade) {
    throw new CliError(
      "not-newer",
      `服务器上的 live 版本 versionCode=${String(live.versionCode)} 不低于本次的 ${String(body.versionCode)}；` +
        "拒绝先上传 89MB。确需回退给落后设备（或同版本续期）时加 --allow-downgrade。",
      1,
      { liveVersionCode: live.versionCode, versionCode: body.versionCode },
    );
  }
  if (live && live.known && live.versionCode > body.versionCode && allowDowngrade) {
    say("允许回退: 服务器 live versionCode=" + String(live.versionCode) + " > 本次 " + String(body.versionCode));
  }

  const existing = findArtifact(status, artifactName);
  let staged;
  // 3) Stage the bytes — unless the server confirms it already holds these exact
  //    bytes. The confirmation is a sha256 the server computed over the file on
  //    disk; `artifacts[].sizeBytes` alone is explicitly NOT trusted for this.
  //    --overwrite means "replace it regardless", so it skips the probe entirely.
  const serverArtifact = existing && !args.overwrite ? await fetchServerArtifact(client, artifactName) : null;
  if (!args.overwrite && serverArtifact && serverArtifact.sha256 === localSha256) {
    say("跳过上传: 服务器已有同名且 sha256 一致的 artifact (" + artifactName + ", " + mb(localSize) + ")");
    staged = { artifact: artifactName, sha256: localSha256, sizeBytes: localSize, alreadyPresent: true, skipped: true };
  } else {
    if (!args.overwrite && serverArtifact && serverArtifact.sha256 !== localSha256) {
      // Both hashes are known and they differ: a real conflict. Asking before
      // replacing ~89 MB of already-published bytes is the right default.
      throw new CliError(
        "artifact-exists",
        `服务器已有同名 artifact (${artifactName}) 但 sha256 与本地不同；` + "确认要替换请加 --overwrite。",
        1,
        { serverSha256: serverArtifact.sha256, localSha256, serverSize: serverArtifact.sizeBytes, localSize },
      );
    }
    const query = "/admin/updates/stage?artifact=" + encodeURIComponent(artifactName) + (args.overwrite ? "&overwrite=1" : "");
    say("上传 " + artifactName + " (" + mb(localSize) + ") -> " + adminUrl);
    staged = await client.upload(query, apkPath);
  }

  if (args["stage-only"]) {
    report(
      { action: "stage", adminUrl, manifest: manifestPath, ...staged },
      [
        "仅上传完成（--stage-only，未激活）",
        "  artifact     : " + staged.artifact,
        "  sha256       : " + staged.sha256,
        "  sizeBytes    : " + String(staged.sizeBytes),
        "  alreadyPresent: " + String(Boolean(staged.alreadyPresent)),
      ],
    );
    return 0;
  }

  // 4) Activate. The body must be the manifest's EXACT bytes: the gateway serves
  // this file verbatim, and the signature covers those bytes.
  const activateQuery = "/admin/updates/activate" + (allowDowngrade ? "?allowDowngrade=1" : "");
  const activated = await client.raw(activateQuery, {
    body: manifestText,
    headers: { "Content-Type": "application/json" },
  });

  const expiring = Number.isFinite(activated.expiresAt) && activated.expiresAt - Date.now() < EXPIRY_WARN_MS;
  const lines = [
    "已激活更新",
    "  versionCode  : " + String(activated.versionCode) + " (" + String(activated.versionName) + ")",
    "  previous     : " + String(activated.previousVersionCode ?? "无"),
    "  artifact     : " + String(activated.artifact),
    "  sha256       : " + String(activated.sha256),
    "  sizeBytes    : " + String(activated.sizeBytes) + "  (" + mb(activated.sizeBytes || 0) + ")",
    "  manifestSha  : " + String(activated.manifestSha256),
    "  fileUrl      : " + String(activated.fileUrl),
    "  expiresAt    : " + new Date(activated.expiresAt).toISOString(),
  ];
  if (expiring) {
    lines.push(
      "警告: 该清单将在 7 天内过期 (" + new Date(activated.expiresAt).toISOString() + ")；" +
        "过期后手机会拒绝该更新，请尽快用 publish.mjs 重新签发。",
    );
  }
  report({ action: "activate", adminUrl, manifest: manifestPath, ...activated, expiringSoon: expiring }, lines);
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      if (error instanceof CliError) {
        process.stderr.write("upload failed [" + error.code + "]: " + error.message + "\n");
        process.exit(error.exitCode);
      }
      process.stderr.write("upload failed: " + (error && error.message ? error.message : String(error)) + "\n");
      process.exit(1);
    });
}
