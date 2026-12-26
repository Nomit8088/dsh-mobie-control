import type { PhoneRegistration } from "@dsh-mobile/protocol";
import type { PlatformAccountFailure, PlatformAccountResult } from "../../agent/platform-account.ts";
import { safePlatformCode, type PlatformFailureDiagnostics, type PlatformRequestDiagnostic } from "../../contracts/platform-diagnostics.ts";
import type { PlatformBusinessConnectResult } from "../../store/platform-business.ts";
import { hostAccessDenied } from "../../store/platform-computers.ts";

type Failure = Exclude<PlatformBusinessConnectResult, { ok: true }> & PlatformFailureDiagnostics;

export function failureLabel(failure: Failure, fallbackStage: string, concise = false): string {
  const code = safePlatformCode(failure.code);
  let reason: string;
  switch (code) {
    case "ERR_TAILNET_PAUSED": reason = "内置网络已暂停，请在连接设置中恢复"; break;
    case "ERR_TAILNET_NOT_READY": reason = "内置网络尚未就绪，请检查网络登录状态"; break;
    case "ERR_BRIDGE_UNAVAILABLE": reason = failure.authorityRefreshing ? "电脑正在恢复平台连接" : "电脑端平台服务暂未就绪"; break;
    case "ERR_BRIDGE_ENDPOINT_NOT_FOUND": reason = "电脑端未开启托管连接入口（HTTP 404），请检查 DSH bridge 配置"; break;
    case "ERR_TLS_PIN_MISMATCH": reason = "实例证书指纹不匹配，请联系管理员核对绑定"; break;
    case "auth/expired": reason = "授权已过期，请核对登录状态后重新申请"; break;
    case "authority/unavailable": reason = "平台授权服务暂不可用，请稍后刷新或联系管理员"; break;
    case "authority/signing-unavailable": reason = "平台签名服务故障，请联系管理员查看“签名与信任”"; break;
    case "trust/stale": reason = "本机信任信息已过期，联网后会自动更新，请稍后重试"; break;
    case "auth/key-revoked": reason = "平台签名密钥已撤销，请重新绑定电脑"; break;
    case "rate/limited": reason = "平台请求过于频繁，请稍后重试"; break;
    case "device/not-approved": reason = "手机登记尚未获批或已失效，请检查登记"; break;
    case "instance/mode-blocked": reason = "实例模式受限，请联系管理员核对模式或等待变更完成"; break;
    case "revision/conflict": reason = "策略修订冲突，请刷新后重试"; break;
    case "permission/denied":
      reason = failure.detail === "missing-member" ? "缺少实例成员资格，请联系管理员添加成员"
        : failure.detail === "missing-phone-grant" ? "此手机缺少实例授权，请联系管理员授权"
        : "平台拒绝访问，请核对当前账号的权限";
      break;
    default:
      switch (failure.error) {
        case "network": reason = "手机暂时无法连接平台"; break;
        case "timeout": reason = "请求超时，请重试"; break;
        case "unauthorized": case "not-logged-in": reason = "请核对账号信息并重新登录"; break;
        case "storage": reason = "本机安全存储失败，请重试"; break;
        case "time-untrusted": case "lease-invalid": reason = "无法验证平台时间或租约，请重新校时并连接"; break;
        case "binding-unavailable": case "binding-invalid": reason = "可信实例绑定不可用，请联系管理员"; break;
        case "connection-unavailable": reason = "还没连上这台电脑，不用重新绑定"; break;
        default: reason = failure.status === 400 ? "平台未接受请求，请核对输入" : "平台请求未完成";
      }
  }
  if (concise) return reason;
  const detail = failure.detail === "missing-member" || failure.detail === "missing-phone-grant" ? failure.detail : undefined;
  return [failure.stage ?? fallbackStage, reason, failure.status && `HTTP ${failure.status}`, code ?? failure.error, detail].filter(Boolean).join(" · ");
}

/** Short retries after a socket that opens and immediately closes. Transport failures keep trying. */
export const FOREGROUND_CONNECT_RETRY_MS = [1000, 3000, 8000] as const;
export const FOREGROUND_TRANSPORT_RETRY_MS = [1000, 3000, 8000, 15000, 30000, 60000] as const;

export function foregroundConnectRetryMs(attempts: number, outcome: "ok" | "retry" | "stop"): number | null {
  if (outcome === "stop") return null;
  if (outcome === "ok") return FOREGROUND_CONNECT_RETRY_MS[attempts] ?? null;
  return FOREGROUND_TRANSPORT_RETRY_MS[Math.min(attempts, FOREGROUND_TRANSPORT_RETRY_MS.length - 1)] ?? 60_000;
}

export function foregroundFailureDelay(attempts: number, failure: Failure): number | null {
  if (hostAccessDenied(failure) || failure.code === "ERR_TLS_PIN_MISMATCH" || failure.code === "ERR_BRIDGE_ENDPOINT_NOT_FOUND"
    || failure.error === "unauthorized" || failure.error === "not-logged-in") return null;
  if (failure.code === "ERR_BRIDGE_UNAVAILABLE") return failure.retryAfterMs ?? 5_000;
  const retry = foregroundConnectRetryMs(attempts, "retry");
  if ("recoverable" in failure) return failure.recoverable || failure.code === "instance/mode-blocked" ? retry : null;
  if (failure.error !== "connection-unavailable") return null;
  switch (failure.code) {
    case undefined: case "authority/unavailable": case "rate/limited": case "instance/mode-blocked": case "auth/expired":
    case "ERR_TAILNET_NOT_READY": case "ERR_TRANSPORT": case "ERR_SOCKET_CLOSED": case "ERR_SOCKET_UNKNOWN":
    case "ERR_SOCKET_SEND_FAILED": return retry;
    default: return null;
  }
}

export function networkRetryCanWake(failure: Failure): boolean {
  if (foregroundFailureDelay(0, failure) === null || failure.retryAfterMs !== undefined || failure.status !== undefined) return false;
  if (failure.code) return ["network", "timeout", "ERR_TAILNET_NOT_READY", "ERR_TRANSPORT", "ERR_SOCKET_CLOSED", "ERR_SOCKET_UNKNOWN", "ERR_SOCKET_SEND_FAILED"].includes(failure.code);
  return failure.error === "network" || failure.error === "timeout" || failure.error === "connection-unavailable";
}

export function homeConnectionLabel(input: {
  showConnecting: boolean;
  connecting: boolean;
  networkReady: boolean;
  offlineLabel: string | null;
  denied: boolean;
  notice: string;
  presence: "online" | "offline" | "unknown";
}): string {
  if (input.showConnecting) {
    if (!input.connecting && !input.networkReady) return "正在恢复手机网络…";
    return input.notice ? `正在重试 · ${input.notice}` : "正在连接电脑…";
  }
  if (input.offlineLabel) return input.notice ? `${input.offlineLabel} · ${input.notice}` : input.offlineLabel;
  if (input.denied) return "此手机未获电脑访问权限";
  if (input.notice) return input.notice;
  if (input.presence === "online") return "电脑在线 · 手机未连接";
  return "电脑未连接 · 状态未知";
}

const timingLabels = { syncTime: "可信时间", binding: "绑定", activate: "租约", ws: "WSS", handshake: "握手",
  acquire: "等待连接", acceptScope: "会话接续" } as const;
const probeLabels = { pong: "收到心跳回应", rpc: "收到业务响应", timeout: "等待超时", closed: "连接结束",
  stale: "连接需要重新验证", cancelled: "探活已取消" } as const;
const connectLabels = { connected: "连接成功", failed: "连接失败", cancelled: "连接已取消" } as const;
const closeLabels = { network: "网络中断", idle: "空闲超时", timeout: "心跳超时", auth: "授权失效", protocol: "协议错误",
  released: "已主动释放", unknown: "原因未知" } as const;
const sessionLabels = { snapshot: "新快照", resumed: "复用历史记录", history: "历史读取", failed: "同步失败" } as const;
const routeLabels = { direct: "直连", derp: "DERP 中继", "peer-relay": "对端中继", unknown: "未知" } as const;

export function diagnosticLines(entries: readonly PlatformRequestDiagnostic[]): string[] {
  const requests = entries.filter(entry => !entry.connection).slice(-5);
  return entries.filter(entry => entry.connection || requests.includes(entry)).map(entry => {
    const at = new Date(entry.at).toLocaleString();
    const total = `${entry.durationMs} ms`;
    const detail = entry.connection;
    if (detail?.path === "mobile/v3 foreground probe") return [at, "mobile/v3 前台探活", probeLabels[detail.outcome], total].join(" · ");
    if (detail?.path === "bot/v1 probe") return [at, "Bot 探活", probeLabels[detail.outcome], total].join(" · ");
    if (detail?.path === "mobile/v3 path" || detail?.path === "bot/v1 path") {
      const label = detail.path === "bot/v1 path" ? "Bot 路径" : "工作台路径";
      return [at, label, routeLabels[detail.route], ...(detail.route === "unknown" ? [] : [total])].join(" · ");
    }
    if (detail?.path === "mobile/v3 close" || detail?.path === "bot/v1 close") {
      return [at, detail.path === "bot/v1 close" ? "Bot 连接结束" : "工作台连接结束", closeLabels[detail.reason]].join(" · ");
    }
    if (detail?.path === "mobile/v3 session") return [at, "工作台会话", detail.warm ? "已显示最近内容" : "打开会话",
      sessionLabels[detail.outcome], total].join(" · ");
    if (detail?.path === "bot/v1 connect") return [at, "Bot 已连接", detail.route === "tailnet-wss" ? "Tailnet" :
      detail.fallback ? "回退公网" : "公网", total].join(" · ");
    if (detail?.path === "bot/v1 retry") return [at, "Bot 重连", `第 ${detail.attempt} 次`, `等待 ${detail.delayMs} ms`].join(" · ");
    if (detail && "stages" in detail) {
      const stages = Object.entries(timingLabels).flatMap(([stage, label]) => {
        const duration = detail.stages[stage as keyof typeof timingLabels];
        return duration === undefined ? [] : [`${label} ${duration} ms`];
      });
      const trust = detail.trust === "reused" ? "复用可信时间" : detail.trust === "synced" ? "已在线校时" : undefined;
      const label = detail.path === "mobile/v3 attach" ? "mobile/v3 会话接续" : "mobile/v3 建连";
      return [at, label, connectLabels[detail.outcome], total, trust, ...stages, safePlatformCode(detail.code),
        detail.authorityRefreshing && "电脑正在刷新授权", detail.reusedLease && "复用未发送租约",
        detail.retryAfterMs && `HTTP 503，${detail.retryAfterMs} ms 后重试`, detail.failures && `503 累计 ${detail.failures} 次`,
        detail.recoveryMs !== undefined && `恢复用时 ${detail.recoveryMs} ms`].filter(Boolean).join(" · ");
    }
    return [at, entry.path, entry.status && `HTTP ${entry.status}`, entry.code, total].filter(Boolean).join(" · ");
  });
}

export interface RemoteList<T> {
  readonly rows: readonly T[] | null;
  readonly checkedAt: number | null;
  readonly failure: PlatformAccountFailure | null;
}

export function emptyList<T>(): RemoteList<T> {
  return { rows: null, checkedAt: null, failure: null };
}

export function refreshedList<T>(previous: RemoteList<T>, result: PlatformAccountResult<readonly T[]>, now: number): RemoteList<T> {
  if (!result.ok) return { ...previous, failure: result };
  return { rows: result.value, checkedAt: now, failure: null };
}

export function sourceLabel<T>({ checkedAt, failure }: RemoteList<T>): string {
  if (checkedAt === null) return failure ? "平台查询失败，当前状态未知" : "正在查询平台";
  return `${failure ? "上次平台数据（已过期）" : "平台查询"} · ${new Date(checkedAt).toLocaleString()}`;
}

export function deviceActions(registrations: RemoteList<PhoneRegistration>, accountId: string | undefined,
  deviceId: string | null, fingerprint: string | null) {
  const phone = registrations.rows?.find(row => row.accountId === accountId && row.deviceId === deviceId
    && row.deviceKeyFingerprint === fingerprint);
  const current = registrations.rows !== null && registrations.failure === null;
  return { phone, canRegister: current && !phone, approved: current && phone?.approval === "approved" && phone.status === "enabled" };
}

export function registrationLabel(registration: PhoneRegistration | undefined): string {
  if (!registration) return "本机尚未登记";
  if (registration.status === "revoked") return "手机登记已撤销，请联系管理员";
  if (registration.status === "disabled") return "手机登记已停用，请联系管理员";
  if (registration.approval === "pending") return "手机登记待审批，请等待管理员审核";
  if (registration.approval === "rejected") return "手机登记未获批准，请联系管理员";
  return "手机登记已批准";
}

export { instanceAvailability } from "../../store/platform-computers.ts";
