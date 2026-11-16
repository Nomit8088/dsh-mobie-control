/**
 * Pure UI logic for the mobile store and screens.
 *
 * Deliberately free of React / React Native / zustand imports so it can be
 * unit-tested with `node --test` (Node 24 type stripping): all domain rules
 * for connection banners, pending cards, pairing input safety, formatting and
 * the connection self-test live here.
 */
import type { ApprovalRequestFrame, InteractionClosedFrame, PendingItem, QuestionItem, QuestionRequestFrame, RespondValue } from "@dsh-mobile/protocol";
import type { ConnectionPhase, HostBinding } from "../contracts/host.ts";
import type { SelfTestStep } from "./deps.ts";

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

export function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

/** URL-safe requestId for session/send (protocol §5.3: 8-128 chars). */
export function makeRequestId(now: number = Date.now(), random: () => number = Math.random): string {
  const time = Math.floor(now).toString(36);
  const noise = Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, "0");
  return `r_${time}${noise}`;
}

/** Request ids must stay stable for retries; timeout/error surfaces keep them. */
export function isRequestId(value: string): boolean {
  return /^[A-Za-z0-9._-]{8,128}$/.test(value);
}

// ---------------------------------------------------------------------------
// Pairing: QR / manual input safety (task requirement #6)
// ---------------------------------------------------------------------------

export const PAIRING_URI_SCHEME = "dshmobile://";
export const MAX_SCANNED_PAYLOAD_CHARS = 2048;

export type PairingRawCheck =
  | { ok: true; uri: string }
  | { ok: false; title: string; hint: string };

/**
 * Cheap, allocation-free checks before handing a scanned/pasted payload to
 * PairingApi.parse(). Rejects non-dshmobile schemes (including http/https),
 * absurd lengths and embedded whitespace. Full field validation (v/u/h/hn/hk/
 * fp/c/exp) happens in the protocol parser; this function's job is to give a
 * friendly message and refuse untrusted schemes early.
 */
export function checkPairingRaw(raw: string): PairingRawCheck {
  const uri = raw.trim();
  if (uri.length === 0) {
    return { ok: false, title: "没有读取到内容", hint: "请对准电脑上的配对二维码，或改用手填。" };
  }
  if (uri.length > MAX_SCANNED_PAYLOAD_CHARS) {
    return { ok: false, title: "二维码内容过长，已拒绝", hint: "DSH Mobile 的配对链接不会这么长，请确认二维码来源。" };
  }
  if (/^https?:\/\//i.test(uri)) {
    return { ok: false, title: "这是网页链接，不是配对二维码", hint: "配对二维码必须以 dshmobile://pair/v1 开头。" };
  }
  if (/\s/.test(uri)) {
    return { ok: false, title: "二维码内容包含空白字符", hint: "请重新扫描；手填时不要输入空格。" };
  }
  if (!uri.toLowerCase().startsWith("dshmobile://")) {
    return { ok: false, title: "不是 DSH Mobile 配对二维码", hint: "请在电脑端的 DSH Mobile bridge 页面生成配对二维码。" };
  }
  return { ok: true, uri };
}

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Normalise "k7q2 m4xz" / "K7Q2-M4XZ" to "K7Q2-M4XZ"; null when invalid. */
export function normalizePairCode(input: string): string | null {
  const compact = input.replace(/[\s-]/g, "").toUpperCase();
  if (compact.length !== 8) return null;
  for (const char of compact) {
    if (!CROCKFORD_ALPHABET.includes(char)) return null;
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

const B64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
const HOST_ID_PATTERN = /^h_[0-9a-f]{32}$/;

export interface ManualPairingInput {
  wsUrl: string;
  pairCode: string;
  hostId?: string;
  hostPubKey?: string;
  tlsFp?: string;
}

export interface ManualPairingErrors {
  wsUrl?: string;
  pairCode?: string;
  hostId?: string;
  hostPubKey?: string;
  tlsFp?: string;
}

/**
 * Manual fallback cannot pin the host identity unless hk/fp are supplied:
 * docs/archive/design/native-mobile-remote-design.md §4.4 ("手填短码不提供身份认证").
 * Only wss:// is accepted: plaintext/ws downgrade is a protocol violation.
 */
export function validateManualPairing(input: ManualPairingInput): ManualPairingErrors {
  const errors: ManualPairingErrors = {};
  const wsUrl = input.wsUrl.trim();
  if (wsUrl.length === 0) {
    errors.wsUrl = "请输入电脑地址（wss://…）";
  } else if (/^(ws|http):\/\//i.test(wsUrl)) {
    errors.wsUrl = "必须使用 wss:// 加密地址，明文连接已禁用";
  } else if (!/^wss:\/\/[^\s/]+/i.test(wsUrl)) {
    errors.wsUrl = "地址必须以 wss:// 开头";
  }
  if (normalizePairCode(input.pairCode) === null) {
    errors.pairCode = "配对码是 8 位字符（可带连字符），例如 K7Q2-M4XZ";
  }
  const hostId = input.hostId?.trim();
  if (hostId !== undefined && hostId.length > 0 && !HOST_ID_PATTERN.test(hostId)) {
    errors.hostId = "主机 ID 格式应为 h_ 加 32 位十六进制";
  }
  const hostPubKey = input.hostPubKey?.trim();
  if (hostPubKey !== undefined && hostPubKey.length > 0 && !B64URL_32_BYTES.test(hostPubKey)) {
    errors.hostPubKey = "主机公钥应是 base64url 编码的 32 字节（43 个字符）";
  }
  const tlsFp = input.tlsFp?.trim();
  if (tlsFp !== undefined && tlsFp.length > 0 && !B64URL_32_BYTES.test(tlsFp)) {
    errors.tlsFp = "证书指纹应是 base64url 编码的 32 字节（43 个字符）";
  }
  return errors;
}

export function hasManualPairingErrors(errors: ManualPairingErrors): boolean {
  return Object.values(errors).some((value) => value !== undefined);
}

export function isPairingPayloadExpired(payload: { exp: number }, now: number = Date.now()): boolean {
  return payload.exp <= now;
}

// ---------------------------------------------------------------------------
// Error description (never leak pairing codes / URIs)
// ---------------------------------------------------------------------------

export function redactSensitive(text: string): string {
  return clampText(
    text
      .replace(/dshmobile:\/\/\S+/gi, "[已隐藏配对链接]")
      .replace(/[?&](c|hk|fp)=[A-Za-z0-9_-]+/gi, "")
      .replace(/\b[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b/g, "[配对码]")
      .replace(/\s+/g, " ")
      .trim(),
    180,
  );
}

export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null) {
    const candidate = (error as { code?: unknown }).code;
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return undefined;
}

export interface DescribedError {
  title: string;
  hint: string;
  code?: string;
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === "object" && error !== null) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

/** Friendly, log-safe description for pairing failures. */
export function describePairingError(error: unknown): DescribedError {
  const name = errorName(error);
  const code = errorCodeOf(error);
  const message = errorMessage(error);
  if (name === "TlsPinMismatchError" || /SPKI pin mismatch|pin mismatch/i.test(message)) {
    return {
      title: "证书指纹不匹配，已中止配对",
      hint: "没有向电脑发送任何设备身份。请确认二维码来自这台电脑；证书轮换后需要重新生成二维码。",
      ...(code === undefined ? {} : { code }),
    };
  }
  if (code !== undefined) {
    if (code === "auth/pairing-code-invalid" || code === "auth/pairing-code-used") {
      return { title: "配对码无效、已过期或已被使用", hint: "请在电脑上重新生成一个配对码，再扫码或手填。", code };
    }
    if (code === "auth/pairing-rate-limited" || code === "transport/rate-limited") {
      return { title: "尝试次数过多，已被限速", hint: "请等待一分钟左右再试，不要连续重试。", code };
    }
    if (code === "protocol/version-unsupported" || code === "internal/unsupported-dsh-version") {
      return { title: "版本不兼容", hint: "请升级 App 或电脑端的 DSH Mobile bridge 后重试。", code };
    }
    if (code === "auth/bad-proof" || code === "auth/certificate-expired") {
      return { title: "设备身份校验失败", hint: "请在本机设置中忘记该电脑后重新配对。", code };
    }
    if (code === "tls-required" || code === "auth/tls-required") {
      return { title: "连接未使用加密 TLS", hint: "配对必须走 wss/https；请检查电脑地址。", code };
    }
    if (code.startsWith("transport/") || code === "internal/upstream-timeout") {
      return { title: "无法连接电脑", hint: "请确认手机可访问电脑地址（局域网或 Tailscale），且电脑端 bridge 正在运行。", code };
    }
  }
  if (/timeout|timed out|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|network|socket|closed/i.test(message)) {
    return { title: "无法连接电脑", hint: "请确认手机可访问电脑地址（局域网或 Tailscale），且电脑端 bridge 正在运行。", ...(code ? { code } : {}) };
  }
  if (/pairing URI must use the dshmobile/i.test(message)) {
    return { title: "不是 DSH Mobile 的配对二维码", hint: "二维码内容必须以 dshmobile://pair/v1 开头。", ...(code ? { code } : {}) };
  }
  if (/pairing URI missing field/i.test(message)) {
    return { title: "二维码缺少必要字段", hint: "二维码可能不完整，请在电脑上重新生成。", ...(code ? { code } : {}) };
  }
  if (/pairing URI protocol version unsupported/i.test(message)) {
    return { title: "二维码版本不受支持", hint: "请升级 App 后重新扫码。", ...(code ? { code } : {}) };
  }
  if (/host key must be 32|fingerprint must be 32|not a valid URL/i.test(message)) {
    return { title: "二维码内容无效", hint: "请在电脑上重新生成配对二维码。", ...(code ? { code } : {}) };
  }
  return {
    title: "配对失败",
    hint: message.length > 0 ? redactSensitive(message) : "请稍后重试；如果反复失败，请在电脑上重新生成配对码。",
    ...(code === undefined ? {} : { code }),
  };
}

/** Generic error text for toasts/banners (already logged-safe). */
export function describeError(error: unknown): string {
  const code = errorCodeOf(error);
  const message = errorMessage(error);
  const base = message.length > 0 ? redactSensitive(message) : "未知错误";
  // The bridge reuses the wire code as the close reason, so a close-carried
  // error can arrive with `message === code`; printing "code: code" reads like
  // a bug report rather than a diagnosis.
  if (code !== undefined && base !== code && base.length > 0) return `${code}: ${base}`;
  return code !== undefined ? code : base;
}

// ---------------------------------------------------------------------------
// Host / session formatting
// ---------------------------------------------------------------------------

export function hostPlatformLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case "windows":
    case "win32":
      return "Windows";
    case "macos":
    case "darwin":
    case "mac":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform.length > 0 ? platform : "未知平台";
  }
}

export function shortHostId(hostId: string): string {
  return hostId.length <= 12 ? hostId : `${hostId.slice(0, 10)}…`;
}

/** 32-byte base64url fingerprint shown in fixed-width groups for visual diffing. */
export function formatFingerprint(value: string): string {
  const groups = value.match(/.{1,4}/g);
  return groups === null ? value : groups.join(" ");
}

export function formatClock(ts: number): string {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function formatRelativeTime(now: number, ts: number | undefined): string {
  if (ts === undefined || !Number.isFinite(ts)) return "未知时间";
  const delta = Math.max(0, now - ts);
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  if (delta < 86_400_000 * 7) return `${Math.floor(delta / 86_400_000)} 天前`;
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function sessionTitle(session: { title?: string; sessionId: string }): string {
  const title = session.title?.trim();
  if (title !== undefined && title.length > 0) return title;
  return "未命名会话";
}

export function sessionSubtitle(session: { running?: boolean; updatedAt?: number; cwd?: string }, now: number): string {
  const parts: string[] = [];
  if (session.running === true) parts.push("运行中");
  parts.push(formatRelativeTime(now, session.updatedAt));
  if (session.cwd !== undefined && session.cwd.length > 0) parts.push(session.cwd);
  return parts.join(" · ");
}

export function hostSummary(host: HostBinding, now: number): string {
  const parts = [hostPlatformLabel(host.platform), formatRelativeTime(now, host.lastUsedAt ?? host.lastSeenAt ?? host.addedAt)];
  return parts.join(" · ");
}

/** WSS/relay display: drop credentials if any ever sneak into a URL. */
export function displayUrl(url: string): string {
  return redactSensitive(url.replace(/^([a-z]+:\/\/)[^@/]+@/i, "$1"));
}

// ---------------------------------------------------------------------------
// Connection phase -> banner / diagnostics
// ---------------------------------------------------------------------------

export type BannerTone = "info" | "warn" | "danger" | "success";

export interface ConnectionBannerModel {
  visible: boolean;
  tone: BannerTone;
  title: string;
  detail?: string;
  action: "retry" | "pair" | "none";
  /** True when the banner represents a hard failure that needs user action. */
  sticky: boolean;
}

export function deriveConnectionBanner(
  phase: ConnectionPhase,
  options?: { hasHost?: boolean; now?: number; receivedAt?: number },
): ConnectionBannerModel {
  const hasHost = options?.hasHost ?? true;
  const now = options?.now ?? Date.now();
  switch (phase.kind) {
    case "ready":
      return { visible: false, tone: "success", title: "已连接", action: "none", sticky: false };
    case "connecting":
      return {
        visible: true,
        tone: "info",
        title: phase.attempt > 1 ? `正在重新连接（第 ${phase.attempt} 次）…` : "正在连接电脑…",
        action: "none",
        sticky: false,
      };
    case "handshaking":
      return { visible: true, tone: "info", title: "正在进行设备认证…", action: "none", sticky: false };
    case "reconnecting": {
      const elapsed = options?.receivedAt === undefined ? 0 : Math.max(0, now - options.receivedAt);
      const remainingMs = Math.max(0, phase.nextRetryInMs - elapsed);
      const seconds = Math.ceil(remainingMs / 1000);
      const closeHint = phase.lastCloseCode === undefined ? "" : `（关闭码 ${phase.lastCloseCode}）`;
      return {
        visible: true,
        tone: "warn",
        title: "连接已断开，正在重连",
        detail: seconds > 0 ? `${seconds} 秒后重试${closeHint}` : `正在重试${closeHint}`,
        action: "retry",
        sticky: false,
      };
    }
    case "revoked":
      return {
        visible: true,
        tone: "danger",
        title: "授权已被电脑吊销",
        detail: `该电脑已解除本机授权，请重新配对。${phase.reason.length > 0 ? `（${redactSensitive(phase.reason)}）` : ""}`,
        action: "pair",
        sticky: true,
      };
    case "fatal":
      return {
        visible: true,
        tone: "danger",
        title: "连接失败",
        detail: `${phase.code !== undefined ? `[${phase.code}] ` : ""}${redactSensitive(phase.message)}`,
        action: hasHost ? "retry" : "none",
        sticky: true,
      };
    case "offline":
    default:
      return {
        visible: true,
        tone: "warn",
        title: hasHost ? "未连接电脑" : "还没有配对电脑",
        detail: hasHost ? "点击重试，或到「我的电脑」切换其他电脑。" : "先添加一台电脑：扫码或手填配对。",
        action: hasHost ? "retry" : "none",
        sticky: true,
      };
  }
}

export function closeCodeMeaning(code: number | undefined): string {
  if (code === undefined) return "无关闭记录";
  switch (code) {
    case 1000:
      return "正常关闭";
    case 4001:
      return "绑定已吊销（需重新配对）";
    case 4002:
      return "协议版本不支持";
    case 4003:
      return "认证失败";
    case 4004:
      return "认证超时";
    case 4005:
      return "被同绑定新连接取代";
    case 4006:
      return "背压/缓冲超限";
    case 4007:
      return "帧过大";
    case 4008:
      return "空闲超时";
    case 4009:
      return "电脑端重启";
    case 4010:
      return "等待授权同步";
    case 4011:
      return "被限速";
    case 4012:
      return "网关链路被拒绝";
    case 4013:
      return "要求 TLS";
    default:
      return `关闭码 ${code}`;
  }
}

export function phaseLabel(phase: ConnectionPhase): string {
  switch (phase.kind) {
    case "ready":
      return "已连接";
    case "connecting":
      return "连接中";
    case "handshaking":
      return "认证中";
    case "reconnecting":
      return "重连中";
    case "revoked":
      return "已吊销";
    case "fatal":
      return "连接失败";
    case "offline":
    default:
      return "未连接";
  }
}

// ---------------------------------------------------------------------------
// Pending (approval / question) cards
// ---------------------------------------------------------------------------

export type PendingKind = "approval" | "question";
export type PendingStatus = "pending" | "submitting" | "submitted" | "settled" | "failed" | "closed-unconfirmed" | "invalid";

export interface PendingApprovalDetail {
  toolName: string;
  reason?: string;
  displayReason?: string;
  commandText?: string;
  diffText?: string;
  callId?: string;
}

export interface PendingQuestionDetail {
  phase: "open" | "continued";
  answerPath: "waterfall" | "answer";
  questions: QuestionItem[];
}

export interface PendingCard {
  pendingId: string;
  kind: PendingKind;
  sessionId: string;
  agentId: string;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  answerable: boolean;
  unavailableReason?: string;
  status: PendingStatus;
  statusDetail?: string;
  outcomeText?: string;
  closedReason?: InteractionClosedFrame["reason"];
  closedAt?: number;
  external?: boolean;
  approval?: PendingApprovalDetail;
  question?: PendingQuestionDetail;
  answeredSummary?: string;
  /** Filled in by the store when the session list is available. */
  sessionTitle?: string;
  /**
   * Owning Workspace, forwarded by the bridge on the pending frame
   * (protocol §5.8/§7.6). Absent means Ungrouped or a host without workspace
   * support (implementation-facts.md §L9).
   */
  workspaceId?: string;
}

/**
 * Card sources are pending frames minus their discriminant, so both live push
 * frames (ApprovalRequestFrame) and pending/list items (PendingItemApproval)
 * can be normalised by the same function.
 */
export type ApprovalCardSource = Omit<ApprovalRequestFrame, "t">;
export type QuestionCardSource = Omit<QuestionRequestFrame, "t"> & {
  questions: QuestionItem[];
  unavailableReason?: "unavailable" | "expired" | "turn-ended" | "revoked";
};

export function pendingCardFromApproval(frame: ApprovalCardSource): PendingCard {
  return {
    pendingId: frame.pendingId,
    kind: "approval",
    sessionId: frame.sessionId,
    agentId: frame.agentId,
    createdAt: frame.createdAt,
    updatedAt: frame.createdAt,
    ...(frame.expiresAt === undefined ? {} : { expiresAt: frame.expiresAt }),
    answerable: frame.answerable,
    status: "pending",
    ...(frame.answerable ? {} : { statusDetail: "不可回答（电脑端标记为不可用）" }),
    ...(frame.workspaceId === undefined ? {} : { workspaceId: frame.workspaceId }),
    approval: {
      toolName: frame.toolName,
      ...(frame.reason === undefined ? {} : { reason: frame.reason }),
      ...(frame.displayReason === undefined ? {} : { displayReason: frame.displayReason }),
      ...(frame.commandText === undefined ? {} : { commandText: frame.commandText }),
      ...(frame.diffText === undefined ? {} : { diffText: frame.diffText }),
      ...(frame.callId === undefined ? {} : { callId: frame.callId }),
    },
  };
}

export function pendingCardFromQuestion(frame: QuestionCardSource): PendingCard {
  return {
    pendingId: frame.pendingId,
    kind: "question",
    sessionId: frame.sessionId,
    agentId: frame.agentId,
    createdAt: frame.createdAt,
    updatedAt: frame.createdAt,
    ...(frame.expiresAt === undefined ? {} : { expiresAt: frame.expiresAt }),
    answerable: frame.answerable,
    status: "pending",
    ...(frame.answerable || frame.unavailableReason === undefined
      ? {}
      : { statusDetail: unavailableReasonText(frame.unavailableReason) }),
    ...(frame.workspaceId === undefined ? {} : { workspaceId: frame.workspaceId }),
    question: {
      phase: frame.phase,
      answerPath: frame.answerPath,
      questions: frame.questions,
    },
  };
}

export function unavailableReasonText(reason: string): string {
  switch (reason) {
    case "unavailable":
      return "电脑端暂时无法回答";
    case "expired":
      return "已过期";
    case "turn-ended":
      return "回合已结束，无法再回答";
    case "revoked":
      return "授权已失效";
    default:
      return redactSensitive(reason);
  }
}

/** outcome.value from interaction/closed settled frames. */
export function formatOutcome(outcome: unknown): string {
  if (typeof outcome === "string") {
    switch (outcome) {
      case "allowed-once":
        return "已允许一次（allowed-once）";
      case "rejected":
        return "已拒绝";
      case "cancelled":
        return "已取消（电脑端）";
      case "unavailable":
        return "不可用（电脑端）";
      case "expired":
        return "已过期";
      default:
        return clampText(redactSensitive(outcome), 80);
    }
  }
  if (typeof outcome === "object" && outcome !== null) {
    const record = outcome as Record<string, unknown>;
    if (record.value !== undefined) return formatOutcome(record.value);
    if (Array.isArray(record.answers) || record.answered === true) return "已回答";
  }
  return "已结算";
}

export function applyClosedToPending(card: PendingCard, frame: InteractionClosedFrame): PendingCard {
  const next: PendingCard = {
    ...card,
    closedReason: frame.reason,
    closedAt: frame.at,
    updatedAt: frame.at,
    answerable: false,
    external: frame.external === true,
  };
  switch (frame.reason) {
    case "settled":
      return {
        ...next,
        status: "settled",
        outcomeText: formatOutcome(frame.outcome?.value),
        statusDetail: frame.outcomeSource === "durable" ? "已由电脑端证据确认" : "已由连接组件确认",
      };
    case "failed":
      return { ...next, status: "failed", statusDetail: "提交失败，可刷新后重试" };
    case "closed-unconfirmed":
      return {
        ...next,
        status: "closed-unconfirmed",
        statusDetail: frame.external === true ? "已在其他端处理或已关闭，结果未知" : "已关闭，结果未知",
      };
    case "cancelled":
      return { ...next, status: "invalid", statusDetail: "已取消" };
    case "turn-ended":
      return { ...next, status: "invalid", statusDetail: "回合已结束" };
    case "host-restarted":
      return { ...next, status: "invalid", statusDetail: "电脑端已重启，请刷新" };
    case "bridge-restarted":
      return { ...next, status: "invalid", statusDetail: "连接组件已重启，请刷新" };
    case "revoked":
      return { ...next, status: "invalid", statusDetail: "授权已失效" };
    case "expired":
      return { ...next, status: "invalid", statusDetail: "已过期" };
    default:
      return { ...next, status: "invalid", statusDetail: "已关闭" };
  }
}

export function applyRespondStarted(card: PendingCard): PendingCard {
  return { ...card, status: "submitting", statusDetail: "正在提交…", updatedAt: Date.now() };
}

/**
 * RespondValue semantics (protocol §7.3): submitted/queued NEVER mean settled;
 * only settleState:"settled" may render a final outcome (no fake success).
 */
export function applyRespondResult(card: PendingCard, value: RespondValue, now: number = Date.now()): PendingCard {
  const duplicateSuffix = value.duplicate === true ? "（重复提交，已按幂等处理）" : "";
  if (value.settleState === "settled") {
    return {
      ...card,
      status: "settled",
      answerable: false,
      updatedAt: now,
      outcomeText: formatOutcome(value.outcome),
      statusDetail: `已结算${duplicateSuffix}`,
    };
  }
  if (value.settleState === "queued") {
    return {
      ...card,
      status: "submitted",
      updatedAt: now,
      statusDetail: `回答已入队，等待电脑端在后续回合处理${duplicateSuffix}`,
    };
  }
  return {
    ...card,
    status: "submitted",
    updatedAt: now,
    statusDetail: `已提交，等待电脑端确认${duplicateSuffix}`,
  };
}

export function pendingStatusLabel(card: PendingCard): string {
  switch (card.status) {
    case "pending":
      return card.answerable ? "待处理" : "不可回答";
    case "submitting":
      return "提交中";
    case "submitted":
      return "已提交";
    case "settled":
      return "已结算";
    case "failed":
      return "提交失败";
    case "closed-unconfirmed":
      return "结果未知";
    case "invalid":
    default:
      return "已失效";
  }
}

export function pendingStatusTone(card: PendingCard): "accent" | "muted" | "success" | "info" | "warn" | "danger" {
  switch (card.status) {
    case "pending":
      return card.answerable ? "accent" : "muted";
    case "submitting":
    case "submitted":
      return "warn";
    case "settled":
      return "success";
    case "failed":
      return "danger";
    case "closed-unconfirmed":
      return "warn";
    case "invalid":
    default:
      return "muted";
  }
}

/** A card may be answered only while live and not already submitted. */
export function isPendingActionable(card: PendingCard): boolean {
  return card.answerable && card.status === "pending";
}

/**
 * A transient submit failure (network timeout / offline) leaves the card
 * answerable on the host side: the user must be able to retry the same card
 * instead of waiting for a reconnect that re-pushes it (A8).
 */
export function isPendingRetryable(card: PendingCard): boolean {
  return card.answerable && card.status === "failed";
}

/**
 * The card can be answered right now: either it was never submitted, or its
 * last submit failed transiently and may be retried. Submitted / settled
 * cards are never included (protocol §7.5: no fake retry, no fake success).
 */
export function isPendingRespondable(card: PendingCard): boolean {
  return isPendingActionable(card) || isPendingRetryable(card);
}

export function pendingCardTitle(card: PendingCard): string {
  if (card.kind === "approval") return `审批 · ${card.approval?.toolName ?? "工具"}`;
  const count = card.question?.questions.length ?? 0;
  const phase = card.question?.phase === "continued" ? "后续回答" : "当前回合";
  return `提问 · ${count} 个问题（${phase}）`;
}

/** Cards the user can or must still act on (a retryable failure included, A8). */
export function isPendingActive(card: PendingCard): boolean {
  return (
    card.status === "pending" ||
    card.status === "submitting" ||
    card.status === "submitted" ||
    isPendingRetryable(card)
  );
}

export function sortPendingCards(cards: ReadonlyArray<PendingCard>): PendingCard[] {
  return [...cards].sort((left, right) => {
    const leftActive = isPendingActive(left);
    const rightActive = isPendingActive(right);
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    return right.createdAt - left.createdAt;
  });
}

export function activePendingCount(cards: ReadonlyArray<PendingCard>): number {
  return cards.filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRetryable(card)).length;
}

export interface PendingMergeResult {
  cards: Record<string, PendingCard>;
  revision: number;
  /** True when new/changed cards arrived (used to trigger re-render/logging). */
  changed: boolean;
}

export interface PendingMergeOptions {
  /**
   * The host restarted: its pending/list revision sequence started over, so
   * the local watermark must not reject the lower revision (A5).
   */
  scopeReset?: boolean;
}

/**
 * Merge pending/list (protocol §7.6): only accept a larger revision (unless the
 * host boot scope was reset); cards that vanish from the active list become
 * read-only ("已失效") instead of being silently deleted (the centre keeps a
 * short history, protocol §7.8).
 */
export function mergePendingList(
  cards: Record<string, PendingCard>,
  currentRevision: number,
  revision: number,
  items: ReadonlyArray<PendingItem>,
  now: number = Date.now(),
  options: PendingMergeOptions = {},
): PendingMergeResult {
  if (revision < currentRevision && options.scopeReset !== true) {
    return { cards, revision: currentRevision, changed: false };
  }
  /**
   * A card whose submit failed transiently can be retried while the host still
   * lists it as answerable (A8). Never resurrect settled / submitted / invalid
   * cards: their outcome is already authoritative.
   */
  const reviveFailed = (existing: PendingCard, fresh: PendingCard): PendingCard | null => {
    if (!isPendingRetryable(existing) || !fresh.answerable) return null;
    return { ...fresh, updatedAt: now };
  };
  const next: Record<string, PendingCard> = { ...cards };
  const seen = new Set<string>();
  let changed = revision !== currentRevision;
  for (const item of items) {
    seen.add(item.pendingId);
    const existing = next[item.pendingId];
    if (item.kind === "approval") {
      const fresh = pendingCardFromApproval(item);
      const revived = existing === undefined ? null : reviveFailed(existing, fresh);
      if (existing === undefined) {
        next[item.pendingId] = fresh;
        changed = true;
      } else if (revived !== null) {
        next[item.pendingId] = revived;
        changed = true;
      } else if (existing.status === "settled" || existing.status === "invalid" || existing.status === "failed") {
        continue;
      } else if (existing.status === "submitting" || existing.status === "submitted") {
        next[item.pendingId] = {
          ...existing,
          answerable: item.answerable,
          approval: fresh.approval,
          updatedAt: now,
        };
      } else {
        next[item.pendingId] = { ...fresh, statusDetail: fresh.statusDetail, updatedAt: now };
        changed = true;
      }
    } else {
      // pending/list item questions are typed `unknown[]` in the protocol
      // package; normalise defensively (the bridge contract guarantees the
      // QuestionItem shape, but the UI must not crash on malformed data).
      const questions = Array.isArray(item.questions)
        ? (item.questions.filter((question): question is QuestionItem => typeof question === "object" && question !== null && typeof (question as QuestionItem).id === "string") as QuestionItem[])
        : [];
      const fresh = pendingCardFromQuestion({
        pendingId: item.pendingId,
        sessionId: item.sessionId,
        agentId: item.agentId,
        callId: item.callId,
        phase: item.phase,
        answerPath: item.answerPath,
        questions,
        createdAt: item.createdAt,
        ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
        answerable: item.answerable,
        ...(item.workspaceId === undefined ? {} : { workspaceId: item.workspaceId }),
      });
      const revived = existing === undefined ? null : reviveFailed(existing, fresh);
      if (existing === undefined) {
        next[item.pendingId] = fresh;
        changed = true;
      } else if (revived !== null) {
        next[item.pendingId] = revived;
        changed = true;
      } else if (existing.status === "settled" || existing.status === "invalid" || existing.status === "failed") {
        continue;
      } else if (existing.status === "submitting" || existing.status === "submitted") {
        next[item.pendingId] = { ...existing, answerable: item.answerable, question: fresh.question, updatedAt: now };
      } else {
        next[item.pendingId] = { ...fresh, updatedAt: now };
        changed = true;
      }
    }
  }
  for (const [pendingId, card] of Object.entries(next)) {
    if (seen.has(pendingId)) continue;
    // A retryable failure vanishes with the interaction as well: the retry
    // button must not survive an authoritative list that no longer has it.
    if (isPendingActive(card)) {
      next[pendingId] = {
        ...card,
        status: "invalid",
        answerable: false,
        statusDetail: "已不在待处理列表（可能已在其他端处理）",
        updatedAt: now,
      };
      changed = true;
    }
  }
  return { cards: next, revision, changed };
}

export function sessionPendingCards(
  cards: Record<string, PendingCard>,
  sessionId: string,
): PendingCard[] {
  return sortPendingCards(Object.values(cards).filter((card) => card.sessionId === sessionId));
}

// ---------------------------------------------------------------------------
// Question answers
// ---------------------------------------------------------------------------

export interface QuestionDraft {
  selected: string[];
  custom: string;
}

export type QuestionDrafts = Record<string, QuestionDraft>;

export function emptyQuestionDraft(question: QuestionItem): QuestionDraft {
  return { selected: [], custom: "" };
}

export function emptyQuestionDrafts(questions: ReadonlyArray<QuestionItem>): QuestionDrafts {
  const drafts: QuestionDrafts = {};
  for (const question of questions) drafts[question.id] = emptyQuestionDraft(question);
  return drafts;
}

/** Toggle an option label; single-select keeps only the newest choice. */
export function toggleQuestionOption(question: QuestionItem, draft: QuestionDraft, label: string): QuestionDraft {
  const multi = question.multiSelect === true;
  if (multi) {
    const selected = draft.selected.includes(label)
      ? draft.selected.filter((item) => item !== label)
      : [...draft.selected, label];
    return { ...draft, selected };
  }
  const selected = draft.selected.includes(label) && draft.selected.length === 1 ? [] : [label];
  return { ...draft, selected };
}

export function isQuestionDraftAnswerable(question: QuestionItem, draft: QuestionDraft): boolean {
  if (draft.selected.length > 0) {
    if (question.multiSelect !== true && draft.selected.length > 1) return false;
    return true;
  }
  return question.allowCustom === true && draft.custom.trim().length > 0;
}

export function allQuestionsAnswerable(questions: ReadonlyArray<QuestionItem>, drafts: QuestionDrafts): boolean {
  if (questions.length === 0) return false;
  return questions.every((question) => {
    const draft = drafts[question.id];
    return draft !== undefined && isQuestionDraftAnswerable(question, draft);
  });
}

/** Build question/respond answers; selected values are option labels (§7.2). */
export function buildQuestionAnswers(
  questions: ReadonlyArray<QuestionItem>,
  drafts: QuestionDrafts,
): Array<{ id: string; selected: string[]; custom?: string }> {
  return questions.map((question) => {
    const draft = drafts[question.id] ?? emptyQuestionDraft(question);
    const custom = draft.custom.trim();
    const answer: { id: string; selected: string[]; custom?: string } = {
      id: question.id,
      selected: question.multiSelect === true ? [...draft.selected] : draft.selected.slice(0, 1),
    };
    if (custom.length > 0) answer.custom = custom;
    return answer;
  });
}

export function summarizeQuestionAnswers(answers: ReadonlyArray<{ selected: string[]; custom?: string }>): string {
  const parts: string[] = [];
  for (const answer of answers) {
    if (answer.selected.length > 0) parts.push(answer.selected.join(" / "));
    if (answer.custom !== undefined && answer.custom.length > 0) parts.push(`“${answer.custom}”`);
  }
  return parts.length === 0 ? "（未提供文字答案）" : clampText(parts.join("；"), 120);
}

// ---------------------------------------------------------------------------
// Self test
// ---------------------------------------------------------------------------

export function summarizeSelfTest(steps: ReadonlyArray<SelfTestStep>): { ok: boolean; passed: number; failed: number; skipped: number } {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const step of steps) {
    if (step.status === "pass") passed += 1;
    else if (step.status === "fail") failed += 1;
    else skipped += 1;
  }
  return { ok: failed === 0 && passed > 0, passed, failed, skipped };
}

export function selfTestTone(status: SelfTestStep["status"]): "success" | "danger" | "muted" {
  return status === "pass" ? "success" : status === "fail" ? "danger" : "muted";
}

export function selfTestStatusLabel(status: SelfTestStep["status"]): string {
  return status === "pass" ? "PASS" : status === "fail" ? "FAIL" : "SKIP";
}

/** Case-insensitive match on a command or skill name and its description. */
export function paletteMatches(entry: { name: string; description: string }, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  return entry.name.toLowerCase().includes(needle) || entry.description.toLowerCase().includes(needle);
}

/**
 * Insert a host skill gesture into the composer. The host recognizes a
 * whitespace-bounded `/name`; an existing gesture is left alone.
 */
export function skillInvocationDraft(current: string, name: string): string {
  const gesture = new RegExp(`(^|\\s)/${name}(?=\\s|$)`);
  if (gesture.test(current)) return current;
  const trimmed = current.trim();
  return trimmed.length === 0 ? `/${name} ` : `/${name} ${trimmed}`;
}
