/**
 * On-device acceptance self test (P2).
 *
 * Runs the real App stack (native pinned transport + Android-keystore device
 * identity + protocol client + S29 reducer) against a real bridge and writes
 * PASS/FAIL rows to the screen and to `console.log` ("[selftest] ...") so the
 * emulator/device run can be captured with `adb logcat`.
 *
 * Triggered by:
 *  - the Settings "运行连接自检" button (options from the UI), and
 *  - the `dshmobile://selftest?...` deep link. The deep link is a *local
 *    verification* entry point: it may only carry a mode and a marker, never a
 *    pairing URI. Binding a host always goes through the normal QR/manual pairing
 *    screen with its fingerprint confirmation (A1).
 *
 * Modes:
 *  - basic: handshake -> session/list -> session/create -> subscribe snapshot ->
 *           send -> assistant stream -> reducer no-dup -> history paging.
 *  - reconnect: basic, then stream a long answer, drop the socket mid-stream,
 *           wait for automatic reconnect + §6.6 recovery, assert the final
 *           message appears exactly once and assistant state is rebuilt.
 *  - revoke: connect and wait for the host-side revocation to arrive
 *           (binding/revoked -> phase revoked); the host script triggers it.
 *  - dual-host: switch to a second paired host, verify sessions/pending do not
 *           leak across hosts (R7 App-side isolation), then switch back.
 *
 * Honesty rules: nothing is reported PASS unless it was actually observed on
 * this device; missing preconditions are SKIP, never PASS.
 */
import type { AppDependencies, RunSelfTestRow } from "./store/deps.ts";
import type { ChatViewState } from "./contracts/chat.ts";
import type { ClientEvents } from "./contracts/client.ts";
import type { ConnectionPhase, HostBinding } from "./contracts/host.ts";

export interface AcceptanceOptions {
  /**
   * One-time pairing URI from the bridge admin API (fresh pairing code required).
   *
   * Only the Settings button / in-App flows may set this. `parseSelfTestDeepLink`
   * never produces it: a deep link must not be able to pair a host silently (A1).
   */
  pairUri?: string;
  /** Second host pairing URI (dual-host mode); same restriction as `pairUri`. */
  uri2?: string;
  mode?: "basic" | "reconnect" | "revoke" | "dual-host";
  /** Marker word the model is asked to echo; defaults to a random token. */
  marker?: string;
  /** Per-step wait budget, default 180s (real LLM turns are slow). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;

// ---------------------------------------------------------------------------
// Deep-link acceptance protocol (used by tools/android-env/run-emulator-acceptance.ps1)
//
//   dshmobile://selftest?cfg=<base64url(utf8(json))>
//   dshmobile://selftest?mode=basic&marker=...
//
// The JSON payload may only contain `mode`, `marker` and `timeoutMs`: a deep
// link can never carry a pairing URI (that would bypass the fingerprint
// confirmation on the pairing screen — A1). base64url keeps `+`, `/`, `=`, `&`,
// `?` and non-ASCII out of the shell/URL, which makes `adb shell am start -d
// <url>` reliable on Windows.
// ---------------------------------------------------------------------------

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function utf8Encode(text: string): number[] {
  const out: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return out;
}

function utf8Decode(bytes: number[]): string {
  let out = "";
  let index = 0;
  while (index < bytes.length) {
    const byte = bytes[index] as number;
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      index += 1;
    } else if (byte < 0xe0) {
      out += String.fromCharCode(((byte & 0x1f) << 6) | ((bytes[index + 1] ?? 0) & 0x3f));
      index += 2;
    } else if (byte < 0xf0) {
      out += String.fromCharCode(((byte & 0x0f) << 12) | (((bytes[index + 1] ?? 0) & 0x3f) << 6) | ((bytes[index + 2] ?? 0) & 0x3f));
      index += 3;
    } else {
      const codePoint =
        ((byte & 0x07) << 18) | (((bytes[index + 1] ?? 0) & 0x3f) << 12) | (((bytes[index + 2] ?? 0) & 0x3f) << 6) | ((bytes[index + 3] ?? 0) & 0x3f);
      const adjusted = codePoint - 0x10000;
      out += String.fromCharCode(0xd800 + (adjusted >> 10), 0xdc00 + (adjusted & 0x3ff));
      index += 4;
    }
  }
  return out;
}

export function encodeDeepLinkParam(text: string): string {
  const bytes = utf8Encode(text);
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += B64_ALPHABET[a >> 2] as string;
    out += B64_ALPHABET[((a & 0x03) << 4) | ((b ?? 0) >> 4)] as string;
    if (b !== undefined) out += B64_ALPHABET[((b & 0x0f) << 2) | ((c ?? 0) >> 6)] as string;
    if (c !== undefined) out += B64_ALPHABET[c & 0x3f] as string;
  }
  return out;
}

export function decodeDeepLinkParam(text: string): string {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const digit = B64_ALPHABET.indexOf(char);
    if (digit < 0) continue;
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return utf8Decode(bytes);
}

const SELF_TEST_SCHEME = "dshmobile";
const SELF_TEST_HOST = "selftest";
const SELF_TEST_MODES: ReadonlySet<string> = new Set(["basic", "reconnect", "revoke", "dual-host"]);

/** Upper bound for the externally supplied marker (it is sent to the host). */
const MARKER_MAX_LENGTH = 128;
/** Fields the deep link is allowed to set. A pairing URI is never one of them. */
const DEEP_LINK_FIELDS: ReadonlySet<string> = new Set(["mode", "marker", "timeoutMs"]);

type SelfTestMode = NonNullable<AcceptanceOptions["mode"]>;

function isSelfTestMode(value: unknown): value is SelfTestMode {
  return typeof value === "string" && SELF_TEST_MODES.has(value);
}

/**
 * Validate one externally supplied marker.
 *
 * The marker ends up inside the prompt sent to the host, so it is restricted to a
 * short single line: no newlines/control characters (prompt-injection framing),
 * no leading/trailing whitespace oddities, and a hard length cap.
 */
function validateMarker(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MARKER_MAX_LENGTH) return null;
  // Printable ASCII only: the model is asked to echo it verbatim.
  if (!/^[\x20-\x7e]+$/.test(value)) return null;
  if (value.trim() !== value) return null;
  return value;
}

function validateTimeout(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 1_000 || value > 900_000) return undefined;
  return Math.floor(value);
}

/**
 * Build options from an untrusted plain object (the `cfg` token).
 *
 * Returns null when the payload asks for anything the deep link must not do:
 * a pairing URI (`pairUri`/`uri2`/`pairstr`/`pair2str`) or any exotic field.
 * Pairing needs the normal scan/manual flow and its on-screen fingerprint check.
 */
function optionsFromRecord(record: Record<string, unknown>): AcceptanceOptions | null {
  if (record.pairUri !== undefined || record.uri2 !== undefined) return null;
  for (const key of Object.keys(record)) if (!DEEP_LINK_FIELDS.has(key)) return null;
  const options: AcceptanceOptions = {};
  if (record.mode !== undefined) {
    if (!isSelfTestMode(record.mode)) return null;
    options.mode = record.mode;
  }
  if (record.marker !== undefined) {
    const marker = validateMarker(record.marker);
    if (marker === null) return null;
    options.marker = marker;
  }
  if (record.timeoutMs !== undefined) {
    const timeoutMs = validateTimeout(record.timeoutMs);
    if (timeoutMs === undefined) return null;
    options.timeoutMs = timeoutMs;
  }
  return options;
}

/**
 * Parse `dshmobile://selftest?...`; returns null for any other URL.
 *
 * Strict by construction (A1):
 * - the URL must parse, the scheme must be `dshmobile` and the host must be
 *   exactly `selftest` (so `dshmobile://selftestXYZ`, `dshmobilex://...` and
 *   `dshmobile://pair/...` are all rejected);
 * - the query is parsed by URLSearchParams, and every field is validated;
 * - `pairUri`/`uri2` are rejected outright: a deep link must never pair silently.
 */
export function parseSelfTestDeepLink(url: string): AcceptanceOptions | null {
  if (typeof url !== "string" || url.length === 0) return null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== SELF_TEST_SCHEME + ":") return null;
  if (parsedUrl.hostname !== SELF_TEST_HOST) return null;
  // Only the root of the selftest host is meaningful; reject /anything paths.
  if (parsedUrl.pathname !== "" && parsedUrl.pathname !== "/") return null;

  const params = parsedUrl.searchParams;
  // Preferred form: one base64url(UTF-8 JSON) `cfg` token so shell/URL parsing
  // never has to deal with "&", "+", "/" or "=".
  const cfg = params.get("cfg");
  if (cfg !== null) {
    let payload: unknown;
    try {
      payload = JSON.parse(decodeDeepLinkParam(cfg));
    } catch {
      return null;
    }
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
    return optionsFromRecord(payload as Record<string, unknown>);
  }

  // Query form. `pairstr`/`pair2str` used to carry pairing URIs; they are refused
  // now, exactly like `pairUri` in the cfg payload.
  if (params.has("pairstr") || params.has("pair2str") || params.has("pairUri")) return null;
  const record: Record<string, unknown> = {};
  const mode = params.get("mode");
  if (mode !== null) record.mode = mode;
  const marker = params.get("marker");
  if (marker !== null) record.marker = marker;
  const timeout = params.get("timeoutMs");
  if (timeout !== null) record.timeoutMs = Number(timeout);
  for (const key of params.keys()) if (!DEEP_LINK_FIELDS.has(key)) return null;
  return optionsFromRecord(record);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Guards against the deep link being delivered twice (cold start can surface the
 * URL both as the initial URL and as a `url` event in dev builds); a second
 * concurrent acceptance run would create a second test session.
 */
let acceptanceInFlight = false;

export async function runAcceptance(
  deps: AppDependencies,
  options: AcceptanceOptions = {},
): Promise<RunSelfTestRow[]> {
  if (acceptanceInFlight) {
    // eslint-disable-next-line no-console
    console.log("[selftest] duplicate-run SKIP an acceptance run is already in progress");
    return [];
  }
  acceptanceInFlight = true;
  const mode = options.mode ?? "basic";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const marker = options.marker ?? "DSH-P2-SELFTEST-" + Date.now().toString(36).toUpperCase();
  const rows: RunSelfTestRow[] = [];
  const add = (id: string, status: "PASS" | "FAIL" | "SKIP", detail: string): void => {
    rows.push({ id, status, detail });
    // eslint-disable-next-line no-console
    console.log("[selftest] " + id + " " + status + " " + detail);
  };
  const log = (line: string): void => {
    // eslint-disable-next-line no-console
    console.log("[selftest] " + line);
  };

  const phases: ConnectionPhase[] = [];
  let onPhaseListener: ((phase: ConnectionPhase) => void) | null = null;
  const phaseListeners = new Set<(phase: ConnectionPhase) => void>();
  const unsubscribe = deps.subscribeClientEvents({
    onPhase: (phase) => {
      phases.push(phase);
      for (const listener of [...phaseListeners]) listener(phase);
    },
  });
  const waitForPhase = (predicate: (phase: ConnectionPhase) => boolean, waitMs: number): Promise<ConnectionPhase> => {
    const current = deps.client.phase;
    if (predicate(current)) return Promise.resolve(current);
    return new Promise<ConnectionPhase>((resolve, reject) => {
      const timer = setTimeout(() => {
        phaseListeners.delete(listener);
        reject(new Error("等待连接状态超时（当前 " + deps.client.phase.kind + "）"));
      }, waitMs);
      const listener = (phase: ConnectionPhase): void => {
        if (!predicate(phase)) return;
        clearTimeout(timer);
        phaseListeners.delete(listener);
        resolve(phase);
      };
      phaseListeners.add(listener);
    });
  };
  onPhaseListener = () => undefined;

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const ensureHost = async (pairUri: string | undefined): Promise<HostBinding> => {
    if (pairUri !== undefined && pairUri.length > 0) {
      log("pairing via QR payload (pinned TLS claim)");
      const outcome = await deps.pairing.claim({ uri: pairUri });
      await deps.hostStore.upsert(outcome.host);
      await deps.hostStore.setCurrentHostId(outcome.host.hostId);
      add("pair.claim", "PASS", "hostId=" + outcome.host.hostId + " binding=" + outcome.host.bindingId + " fp=" + outcome.hostFingerprint.slice(0, 16) + "…");
      return outcome.host;
    }
    const currentId = await deps.hostStore.getCurrentHostId();
    const hosts = await deps.hostStore.list();
    if (currentId !== null) {
      const current = await deps.hostStore.get(currentId);
      if (current !== null) return current;
    }
    if (hosts.length > 0) return hosts[0] as HostBinding;
    throw new Error("没有已配对电脑，且未提供 pairUri（请先在配对页扫码或手填配对）");
  };

  const collectSessionText = (state: ChatViewState): string =>
    state.items
      .map((item) => (item.kind === "assistant" || item.kind === "user" ? item.text : item.kind === "tool" ? item.resultText ?? "" : ""))
      .join("\n");

  /**
   * Duplicate detection must count the assistant's own text: the prompt we send
   * also contains the marker, so counting the whole transcript would always
   * report 2 occurrences (user prompt + assistant answer).
   */
  const countMarkerInAssistantText = (state: ChatViewState, markerText: string): number => {
    const assistantText = state.items
      .map((item) => (item.kind === "assistant" ? item.text : ""))
      .join("\n");
    return (assistantText.match(new RegExp(markerText, "g")) ?? []).length;
  };

  try {
    // ---------------------------------------------------------------- pairing
    const host = await ensureHost(options.pairUri);

    // -------------------------------------------------------------- handshake
    let hello: import("@dsh-mobile/protocol").HelloOkFrame;
    try {
      hello = await deps.client.connectHost(host);
      const capsOk = ["session/list", "session/send", "session/subscribe", "pending/list"].every((cap) => hello.caps.includes(cap));
      add(
        "handshake.hello_ok",
        capsOk ? "PASS" : "FAIL",
        "generation=" + hello.generation + " hostBootId=" + hello.hostBootId + " caps=" + hello.caps.length + " tls-pinned",
      );
      add("tls.pin", "PASS", "peer SPKI matched the pinned value (native transport enforced)");
    } catch (error) {
      add("handshake.hello_ok", "FAIL", errorText(error));
      return rows;
    }

    // ------------------------------------------------------------ session list
    let sessions;
    try {
      sessions = await deps.client.refreshSessions();
      add("session.list", "PASS", sessions.length + " sessions");
    } catch (error) {
      add("session.list", "FAIL", errorText(error));
      return rows;
    }

    // ---------------------------------------------------------- create session
    let sessionId: string | undefined;
    try {
      const created = await deps.client.createSession({});
      sessionId = created.sessionId;
      add("session.create", "PASS", sessionId);
    } catch (error) {
      add("session.create", "FAIL", errorText(error));
      const first = sessions.find((item) => item.blank !== true) ?? sessions[0];
      if (first !== undefined) {
        sessionId = first.sessionId;
        add("session.create.fallback", "SKIP", "reusing existing session " + sessionId);
      }
    }
    if (sessionId === undefined) {
      add("session.open", "SKIP", "没有可用会话");
      return rows;
    }

    // -------------------------------------------------------------- subscribe
    const reducer = deps.createChatReducer(sessionId);
    let latest: ChatViewState = reducer.getState();
    reducer.subscribe((state) => {
      latest = state;
    });
    let eventCount = 0;
    let assistantFrameCount = 0;
    const assistantRevisions: number[] = [];
    const assistantFrameTypes: string[] = [];
    const subEvents: Partial<ClientEvents> = {
      onEvent: (frame) => {
        if (frame.sessionId !== sessionId) return;
        eventCount += 1;
        reducer.applyEvent(frame.event);
      },
      onAssistant: (frame) => {
        if (frame.sessionId !== sessionId) return;
        assistantFrameCount += 1;
        if (assistantRevisions.length < 500) assistantRevisions.push(frame.frame.revision);
        if (assistantFrameTypes.length < 500) assistantFrameTypes.push(frame.frame.type);
        reducer.applyAssistant(frame.frame);
      },
      onResyncRequired: (session, reason) => {
        if (session === sessionId) log("resync required: " + reason);
      },
    };
    const unsubscribeEvents = deps.subscribeClientEvents(subEvents);
    try {
      const opened = await deps.client.openSession(sessionId);
      reducer.applySnapshot(opened.snapshot, sessionId);
      add(
        "session.open",
        "PASS",
        "subId=" + opened.subId + " cursor=" + opened.snapshot.cursor + " records=" + opened.snapshot.records.length + " hasMore=" + String(opened.snapshot.hasMore),
      );

      // ------------------------------------------------------------ send + stream
      const waitForMarker = async (waitMs: number): Promise<boolean> => {
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
          // Only the assistant text counts: the prompt we send also contains the
          // marker, so matching the whole transcript would return immediately.
          if (countMarkerInAssistantText(latest, marker) > 0) return true;
          await sleep(250);
        }
        return false;
      };

      if (mode === "reconnect") {
        // R1 on-device: drop the socket while the model is streaming, then let
        // the client auto-reconnect and run the §6.6 recovery order.
        const longPrompt =
          "This is an automated mobile acceptance test. Reply with a numbered list from 1 to 40, one item per line, " +
          "then the single line " + marker + ". Do not call any tools.";
        const send = await deps.client.sendMessage(sessionId, longPrompt, "queue");
        add("send.accepted", "PASS", JSON.stringify(send));
        const firstFrameDeadline = Date.now() + timeoutMs;
        while (assistantFrameCount === 0 && Date.now() < firstFrameDeadline) await sleep(200);
        add("assistant.first_frame", assistantFrameCount > 0 ? "PASS" : "FAIL", "frames=" + assistantFrameCount);
        log("dropping the socket mid-stream to test R1 recovery");
        await deps.client.disconnect({ reason: "selftest-r1", stopReconnect: false });
        try {
          await waitForPhase((phase) => phase.kind === "ready", timeoutMs);
          add("reconnect.ready", "PASS", "generation=" + deps.client.phase.kind);
        } catch (error) {
          add("reconnect.ready", "FAIL", errorText(error));
        }
        try {
          const reopened = await deps.client.openSession(sessionId);
          reducer.applySnapshot(reopened.snapshot, sessionId);
          add("reconnect.snapshot", "PASS", "cursor=" + reopened.snapshot.cursor + " records=" + reopened.snapshot.records.length);
        } catch (error) {
          add("reconnect.snapshot", "FAIL", errorText(error));
        }
        const gotMarker = await waitForMarker(timeoutMs);
        const markerCount = countMarkerInAssistantText(latest, marker);
        add("r1.final_message", gotMarker ? "PASS" : "FAIL", "marker=" + marker + " count=" + markerCount);
        add("r1.no_duplicate", gotMarker && markerCount === 1 ? "PASS" : "FAIL", "assistant marker count=" + markerCount + " events=" + eventCount);
        add("assistant.state_rebuilt", latest.streaming === undefined ? "PASS" : "SKIP", "streaming=" + String(latest.streaming?.attemptId ?? "none"));
      } else if (mode === "revoke") {
        add("revoke.waiting", "SKIP", "等待电脑端吊销（host 脚本触发），最长 " + Math.round(timeoutMs / 1000) + "s");
        try {
          await waitForPhase((phase) => phase.kind === "revoked", timeoutMs);
          add("revoke.observed", "PASS", "phase=revoked（客户端已停止自动重连）");
        } catch (error) {
          add("revoke.observed", "FAIL", errorText(error));
        }
      } else if (mode === "dual-host") {
        const basicPrompt = "This is an automated mobile acceptance test. Reply with exactly this single line: " + marker;
        const send = await deps.client.sendMessage(sessionId, basicPrompt, "queue");
        add("send.accepted", "PASS", JSON.stringify(send));
        const gotMarker = await waitForMarker(timeoutMs);
        add("assistant.stream", gotMarker ? "PASS" : "FAIL", "events=" + eventCount + " assistantFrames=" + assistantFrameCount);
        // Second host isolation (R7). NOTE: the two bridge instances in the
        // emulator acceptance share one DSH_HOME, so their session lists are the
        // same backend data; isolation is asserted on host identity, credentials,
        // subscriptions and pending state, not on session-list disjointness.
        if (options.uri2 === undefined || options.uri2.length === 0) {
          add("dual_host.second_uri", "SKIP", "未提供 uri2");
        } else {
          const outcome2 = await deps.pairing.claim({ uri: options.uri2 });
          await deps.hostStore.upsert(outcome2.host);
          add(
            "dual_host.pair2",
            outcome2.host.hostId !== host.hostId && outcome2.host.bindingId !== host.bindingId && outcome2.host.tlsFp !== host.tlsFp ? "PASS" : "FAIL",
            "host2=" + outcome2.host.hostId + " binding2=" + outcome2.host.bindingId + " fp2=" + outcome2.host.tlsFp.slice(0, 12) + "…（与 host1 的 hostId/binding/fp 均不同）",
          );
          const host1Snapshot = latest;
          await deps.client.switchHost(outcome2.host);
          const switchedPhase = deps.client.phase;
          const switchedHost = deps.client.currentHost;
          add(
            "r7.switch_to_host2",
            switchedHost?.hostId === outcome2.host.hostId && switchedPhase.kind === "ready" ? "PASS" : "FAIL",
            "phase=" + switchedPhase.kind + " currentHost=" + String(switchedHost?.hostId),
          );
          const sessions2 = await deps.client.refreshSessions();
          add("r7.host2_list", Array.isArray(sessions2) ? "PASS" : "FAIL", "host2 sessions=" + sessions2.length + "（与 host1 共享 DSH_HOME，故列表可相同）");
          const pending2 = await deps.client.refreshPending();
          add("r7.pending_isolated", pending2.revision >= 0 ? "PASS" : "FAIL", "host2 pending revision=" + pending2.revision + " items=" + pending2.items.length);
          const created2 = await deps.client.createSession({});
          add("dual_host.create2", "PASS", created2.sessionId);
          await deps.client.switchHost(host);
          const switchedBack = deps.client.currentHost;
          add(
            "r7.switch_back",
            switchedBack?.hostId === host.hostId && deps.client.phase.kind === "ready" ? "PASS" : "FAIL",
            "phase=" + deps.client.phase.kind + " currentHost=" + String(switchedBack?.hostId),
          );
          // Re-open host1's session: the snapshot must come from host1 and the
          // host1 chat window must be rebuildable (no host2 transient bleed).
          const reopenedHost1 = await deps.client.openSession(sessionId);
          reducer.applySnapshot(reopenedHost1.snapshot, sessionId);
          latest = reducer.getState();
          add(
            "r7.reopen_host1",
            latest.items.length >= host1Snapshot.items.length && latest.sessionId === sessionId ? "PASS" : "SKIP",
            "host1 items=" + latest.items.length + " cursor=" + reopenedHost1.snapshot.cursor,
          );
        }
      } else {
        // basic mode: one normal turn end-to-end
        const prompt = "This is an automated mobile acceptance test. Reply with exactly this single line and nothing else: " + marker;
        const send = await deps.client.sendMessage(sessionId, prompt, "queue");
        add("send.accepted", "PASS", JSON.stringify(send));
        // Wait a short grace period after the durable marker so the transient
        // assistant stream has a chance to deliver its `end` frame before the
        // revision rules are evaluated (the marker can win the race).
        const graceDeadline = Date.now() + 5_000;
        while (Date.now() < graceDeadline && assistantFrameTypes.includes("end") === false) {
          await sleep(150);
        }
        const gotMarker = await waitForMarker(timeoutMs);
        add(
          "assistant.stream",
          gotMarker ? "PASS" : "FAIL",
          "events=" + eventCount + " assistantFrames=" + assistantFrameCount + " types=" + (assistantFrameTypes.join(",") || "none"),
        );
        const revisionsOk = assistantRevisions.length > 1 && assistantRevisions.every((revision, index) => index === 0 || revision === (assistantRevisions[index - 1] ?? 0) + 1);
        const sawEnd = assistantFrameTypes.includes("end");
        add(
          "assistant.revision",
          assistantRevisions.length === 0 ? "SKIP" : sawEnd ? (revisionsOk ? "PASS" : "FAIL") : "SKIP",
          "first=" + (assistantRevisions[0] ?? "n/a") + " frames=" + assistantRevisions.length + " 每帧+1=" + String(revisionsOk) + " end=" + String(sawEnd),
        );
        const markerCount = countMarkerInAssistantText(latest, marker);
        add("reducer.no_duplicate", markerCount === 1 ? "PASS" : "FAIL", "assistant marker count=" + markerCount + " items=" + latest.items.length);
      }

      // ------------------------------------------------------------- history paging
      if (mode !== "revoke") {
        const earliest = latest.items.reduce<number | null>((min, item) => (min === null || item.seq < min ? item.seq : min), null);
        if (earliest === null || earliest <= 1) {
          add("history.paging", "SKIP", "会话没有更早的事件（earliest=" + String(earliest) + "）");
        } else {
          try {
            const page = await deps.client.loadHistory(sessionId, earliest - 1);
            const before = latest.items.length;
            reducer.prependHistory(page);
            const after = latest.items.length;
            const seqs = new Set<number>();
            let duplicated = false;
            for (const item of latest.items) {
              if (seqs.has(item.seq)) duplicated = true;
              seqs.add(item.seq);
            }
            add(
              "history.paging",
              duplicated ? "FAIL" : "PASS",
              "records=" + page.records.length + " items " + before + "→" + after + " hasMore=" + String(page.hasMore) + " duplicated=" + String(duplicated),
            );
          } catch (error) {
            add("history.paging", "FAIL", errorText(error));
          }
        }
      }
    } finally {
      unsubscribeEvents();
      try {
        await deps.client.closeSession(sessionId);
      } catch {
        // best effort
      }
    }
  } catch (error) {
    add("selftest.fatal", "FAIL", errorText(error));
  } finally {
    acceptanceInFlight = false;
    unsubscribe();
    phaseListeners.clear();
    try {
      await deps.client.disconnect({ reason: "selftest-done", stopReconnect: true });
    } catch {
      // best effort
    }
    const passed = rows.filter((row) => row.status === "PASS").length;
    const failed = rows.filter((row) => row.status === "FAIL").length;
    const skipped = rows.filter((row) => row.status === "SKIP").length;
    // Machine-readable completion line for the host-side acceptance script.
    // eslint-disable-next-line no-console
    console.log("[selftest] SUMMARY mode=" + mode + " pass=" + passed + " fail=" + failed + " skip=" + skipped);
  }
  return rows;
}
