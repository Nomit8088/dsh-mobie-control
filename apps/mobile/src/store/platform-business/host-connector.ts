import { sha256 } from "@noble/hashes/sha2.js";
import { b64urlEncode, checkPlatformTime, fromUtf8, toHex } from "@dsh-mobile/protocol";
import type { PlatformBusinessConnectBundle } from "../../agent/platform-account.ts";
import { platformEd25519Verify } from "../../agent/platform-verify.ts";
import { platformElapsedMs, platformExceptionCode, platformMonotonicNow, type PlatformConnectStage } from "../../contracts/platform-diagnostics.ts";
import { platformGenerationMatches, type PlatformTransportGeneration } from "../../contracts/platform-transport.ts";
import { bridgeOriginFromSocketUrl } from "../../dev-preview/policy.ts";
import { BridgeUpgradeUnavailable, connectPlatformBusiness, type PlatformBusinessConnectOptions } from "../../transport/platform-business.ts";
import { connectIrohBusiness } from "../../transport/iroh-business.ts";
import type { OpenedPlatformConnection, PlatformConnectionSubject } from "../../transport/platform-connections.ts";
import { validateBinding } from "./parsers.ts";
import type { PlatformBusinessConnectResult, PlatformBusinessOptions, VerifiedPlatformBinding } from "./types.ts";

type Options = Pick<PlatformBusinessOptions, "account" | "platformId" | "platformOrigin" | "verifiedRegistration" | "crypto" | "transport" | "iroh">;
type Failure = Exclude<PlatformBusinessConnectResult, { ok: true }>;
const UNUSED_LEASE_WINDOW_MS = 30_000;
const IROH_CONNECT_TIMEOUT_MS = 12_000;

interface UpgradeRetry {
  subject: PlatformConnectionSubject;
  generation: PlatformTransportGeneration;
  started: number;
  failures: number;
  nextAt: number;
  authorityRefreshing: boolean;
  unused?: PlatformBusinessConnectBundle;
  unusedUntil: number;
  cleanup: ReturnType<typeof setTimeout>;
}

/** One managed dialer per connection pool. It never selects or persists the UI's active scope. */
export class PlatformHostConnector {
  private readonly options: Options;
  private readonly upgradeRetries = new Map<string, UpgradeRetry>();
  private readonly registeredIrohKeys = new Set<string>();
  private readonly registeredIrohScopes = new Set<string>();

  constructor(options: Options) { this.options = options; }

  invalidate(matches: (subject: PlatformConnectionSubject) => boolean = () => true): void {
    for (const [key, retry] of this.upgradeRetries) if (matches(retry.subject)) {
      clearTimeout(retry.cleanup);
      this.upgradeRetries.delete(key);
    }
  }

  private deferUpgrade(subject: PlatformConnectionSubject, generation: PlatformTransportGeneration,
    error: BridgeUpgradeUnavailable, started: number, previous: UpgradeRetry | undefined,
    unused: PlatformBusinessConnectBundle | undefined, unusedUntil: number): void {
    const nextAt = platformMonotonicNow() + error.retryAfterMs;
    const cleanup = setTimeout(() => {
      if (this.upgradeRetries.get(subject.hostId)?.cleanup === cleanup) this.upgradeRetries.delete(subject.hostId);
    }, Math.max(UNUSED_LEASE_WINDOW_MS, error.retryAfterMs + 1_000));
    (cleanup as unknown as { unref?: () => void }).unref?.();
    this.upgradeRetries.set(subject.hostId, {
      subject, generation, nextAt, started: previous?.started ?? started, failures: (previous?.failures ?? 0) + 1,
      authorityRefreshing: error.authorityRefreshing, unused: nextAt < unusedUntil ? unused : undefined, unusedUntil, cleanup,
    });
  }

  async openHost(subject: PlatformConnectionSubject, controller: AbortController, isCurrent: () => boolean,
    callbacks: Pick<PlatformBusinessConnectOptions, "onText" | "onClosed">): Promise<Failure | OpenedPlatformConnection> {
    const options = this.options;
    const { account } = options;
    const generation = account.currentGeneration();
    const started = platformMonotonicNow();
    const retry = this.upgradeRetries.get(subject.hostId);
    const previous = retry && retry.subject.registrationId === subject.registrationId && this.currentSubject(retry.subject)
      && platformGenerationMatches(retry.generation, generation) ? retry : undefined;
    if (previous && previous.nextAt > started) {
      return { ok: false, error: "connection-unavailable", code: "ERR_BRIDGE_UNAVAILABLE", status: 503,
        stage: "ws", retryAfterMs: Math.ceil(previous.nextAt - started), authorityRefreshing: previous.authorityRefreshing };
    }
    // Take before the first await. A failed or cancelled handshake cannot put the offer back.
    if (retry) clearTimeout(retry.cleanup);
    this.upgradeRetries.delete(subject.hostId);
    let unused: PlatformBusinessConnectBundle | undefined;
    let reusedLease = false;
    let unavailable: BridgeUpgradeUnavailable | undefined;
    let stageStarted = started;
    let stage: PlatformConnectStage = "syncTime";
    const stages: Partial<Record<PlatformConnectStage, number>> = {};
    let trust: "reused" | "synced" | undefined;
    let connected = false;
    let failureCode: string | undefined;
    const nextStage = (next: PlatformConnectStage) => {
      stages[stage] = platformElapsedMs(stageStarted);
      stage = next;
      stageStarted = platformMonotonicNow();
    };
    const rejected = (failure: Failure): Failure => {
      failureCode = failure.code ?? failure.error;
      return { ...failure, stage: failure.stage ?? stage };
    };
    const failed = (code: string) => rejected({ ok: false, error: "connection-unavailable", code });
    const preparingCurrent = () => isCurrent() && platformGenerationMatches(generation, account.currentGeneration());
    try {
      if (!preparingCurrent()) return failed("stale-generation");
      const timeResult = await account.ensureBusinessTime({ signal: controller.signal });
      if (!preparingCurrent()) return failed("stale-generation");
      if (!timeResult.ok) return rejected(timeResult);
      trust = timeResult.value;
      const time = account.sampleTrustedTime();
      if (!checkPlatformTime(time).ok) return failed("time-untrusted");
      // The account client alone negotiates the batched or legacy Gateway API.
      nextStage("binding");
      const saved = previous?.unused;
      if (saved && previous && platformMonotonicNow() < previous.unusedUntil && saved.binding.expiresAt > time.now
        && saved.activation.lease.expiresAt > time.now && account.canRetryBusinessLease?.(saved.activation.lease, subject)) {
        unused = saved;
        reusedLease = true;
      } else {
        const prepared = await account.prepareBusinessConnect({
          hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal,
        });
        if (!preparingCurrent()) return failed("stale-generation");
        if (!prepared.ok) return rejected(prepared);
        unused = prepared.value;
      }
      const bindingTime = account.sampleTrustedTime();
      if (!checkPlatformTime(bindingTime).ok) return failed("time-untrusted");
      let binding: VerifiedPlatformBinding;
      try { binding = validateBinding(unused.binding, subject, bindingTime.now); } catch {
        return rejected({ ok: false, error: "binding-invalid" });
      }
      nextStage("activate");
      const { signedLease } = unused.activation;
      const nonce = b64urlEncode(await options.crypto.randomBytes(32));
      const bindingCurrent = () => {
        // Accepted connections may be shared by the foreground, overview and background holders.
        if (!(connected ? isCurrent() : preparingCurrent())) return false;
        const sample = account.sampleTrustedTime();
        return checkPlatformTime(sample).ok && sample.now < binding.expiresAt;
      };
      if (!bindingCurrent()) return failed("stale-generation");
      nextStage("ws");
      if (binding.iroh && options.iroh) {
        const irohAdapter = options.iroh;
        const canFallbackWss = binding.socketUrl.length > 0 && binding.tlsSpkiSha256B64.length > 0;
        const irohController = new AbortController();
        const onOuterAbort = () => irohController.abort();
        if (controller.signal.aborted) irohController.abort();
        else controller.signal.addEventListener("abort", onOuterAbort, { once: true });
        let irohTimer: ReturnType<typeof setTimeout> | undefined;
        let irohTimedOut = false;
        const irohTimeoutPromise = new Promise<never>((_, reject) => {
          irohTimer = setTimeout(() => {
            irohTimedOut = true;
            irohController.abort();
            reject(Object.assign(new Error("iroh_timeout"), { code: "iroh_timeout" }));
          }, IROH_CONNECT_TIMEOUT_MS);
          (irohTimer as unknown as { unref?: () => void }).unref?.();
        });
        try {
          const scopeKey = `${subject.registrationId}:${binding.iroh.relayUrl ?? ""}`;
          const attempt = (async () => {
            let startedIroh: { readonly endpointId: string; readonly relayUrl?: string | null };
            let needsKick = false;
            if (!this.registeredIrohScopes.has(scopeKey) && account.registerIrohEndpoint) {
              // Bind local endpoint key without dialing the relay yet when not started, so
              // Gateway authorizes the endpointId BEFORE the very first relay WebSocket upgrade.
              const existingId = irohAdapter.currentEndpointId?.() ?? null;
              startedIroh = existingId
                ? await irohAdapter.start(binding.iroh!.relayUrl)
                : await irohAdapter.start(undefined);
              const regKey = `${subject.registrationId}:${startedIroh.endpointId}:${binding.iroh!.relayUrl ?? ""}`;
              if (!this.registeredIrohKeys.has(regKey)) {
                const regRes = await account.registerIrohEndpoint({
                  registrationId: subject.registrationId,
                  endpointId: startedIroh.endpointId,
                  ...(binding.iroh!.relayUrl && { relayUrl: binding.iroh!.relayUrl }),
                  signal: irohController.signal,
                }).catch(() => null);
                if (!regRes?.ok) throw Object.assign(new Error("iroh_register_failed"), { code: "iroh_register_failed" });
                this.registeredIrohKeys.add(regKey);
                this.registeredIrohScopes.add(scopeKey);
                needsKick = existingId !== null;
              }
              if (binding.iroh!.relayUrl) {
                await irohAdapter.start(binding.iroh!.relayUrl);
              }
              if (needsKick) await irohAdapter.networkChanged?.();
            } else {
              startedIroh = await irohAdapter.start(binding.iroh!.relayUrl);
              const regKey = `${subject.registrationId}:${startedIroh.endpointId}:${binding.iroh!.relayUrl ?? ""}`;
              if (!this.registeredIrohKeys.has(regKey) && account.registerIrohEndpoint) {
                const regRes = await account.registerIrohEndpoint({
                  registrationId: subject.registrationId,
                  endpointId: startedIroh.endpointId,
                  ...(binding.iroh!.relayUrl && { relayUrl: binding.iroh!.relayUrl }),
                  signal: irohController.signal,
                }).catch(() => null);
                if (regRes?.ok) {
                  this.registeredIrohKeys.add(regKey);
                  await irohAdapter.networkChanged?.();
                }
              }
            }
            if (!preparingCurrent() || irohController.signal.aborted) {
              throw Object.assign(new Error("stale-generation"), { code: "stale-generation" });
            }
            return connectIrohBusiness({
              adapter: irohAdapter,
              iroh: binding.iroh!,
              lease: signedLease,
              bindingId: binding.bindingId,
              deviceId: subject.deviceId,
              hostId: subject.hostId,
              hostPublicKey: binding.hostPublicKey,
              platformId: subject.platformId,
              origin: subject.platformOrigin,
              bootstrap: {
                archivedFilter: "hide",
                includeWorkspaces: true,
                includeSessions: true,
                includePending: true,
              },
              sign: (message) => options.crypto.signText(message),
              verify: platformEd25519Verify,
              time: () => account.sampleTrustedTime(),
              isCurrent: bindingCurrent,
              signal: irohController.signal,
              ...callbacks,
            });
          })();
          const irohAccepted = await Promise.race([attempt, irohTimeoutPromise]);
          const expiresAt = Math.min(binding.expiresAt, irohAccepted.expiresAt, irohAccepted.context.policyExpiresAt);
          const authorized = () => bindingCurrent() && account.sampleTrustedTime().now < expiresAt;
          if (!authorized()) {
            irohAccepted.socket.close();
            return failed("stale-generation");
          }
          connected = true;
          return {
            ok: true,
            accepted: { context: irohAccepted.context, lease: irohAccepted.lease, socket: irohAccepted.socket },
            expiresAt,
            authorized,
            hostInfo: irohAccepted.hostInfo,
            consumeBootstrap: irohAccepted.consumeBootstrap,
            quicMigrating: true,
            renewInBand: async () => {
              const refreshed = await account.prepareBusinessConnect({
                hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal,
              });
              if (!refreshed.ok || !isCurrent()) return null;
              return irohAccepted.renewInBand(refreshed.value.activation.signedLease);
            },
          };
        } catch (irohErr) {
          if (controller.signal.aborted || !preparingCurrent() || !canFallbackWss) {
            throw irohErr;
          }
          // Fall through cleanly to Tailnet WSS /mobile/v3 when iroh fails or times out.
          const fallbackCode = irohTimedOut ? "iroh_timeout" : (platformExceptionCode(irohErr) ?? "iroh_failed");
          account.recordConnectionDiagnostic({
            path: "mobile/v3 connect",
            durationMs: platformElapsedMs(started),
            stages: { ...stages, [stage]: platformElapsedMs(stageStarted) },
            outcome: "failed",
            code: fallbackCode,
          }, generation);
          nextStage("ws");
        } finally {
          if (irohTimer) clearTimeout(irohTimer);
          controller.signal.removeEventListener("abort", onOuterAbort);
        }
      }
      const accepted = await connectPlatformBusiness({
        transport: options.transport,
        url: binding.socketUrl,
        expectedSpkiB64: binding.tlsSpkiSha256B64,
        handshake: {
          lease: signedLease, bindingId: binding.bindingId, connectionNonce: nonce,
          deviceId: subject.deviceId, deviceKeyFingerprint: subject.deviceKeyFingerprint, hostId: subject.hostId,
          hostKeyFingerprint: binding.hostKeyFingerprint, hostPublicKey: binding.hostPublicKey,
          platformId: subject.platformId, origin: subject.platformOrigin, keyset: () => account.getEffectiveKeyset(),
          sign: (message) => options.crypto.signText(fromUtf8(message)), verify: platformEd25519Verify,
          sha256Hex: (bytes) => toHex(sha256(bytes)), time: () => account.sampleTrustedTime(), isCurrent: bindingCurrent,
        },
        signal: controller.signal,
        onSocketOpen: () => { unused = undefined; nextStage("handshake"); },
        ...callbacks,
      });
      const expiresAt = Math.min(binding.expiresAt, accepted.lease.expiresAt, accepted.context.policyExpiresAt);
      const authorized = () => bindingCurrent() && account.sampleTrustedTime().now < expiresAt;
      if (!authorized()) {
        accepted.socket.close();
        return failed("stale-generation");
      }
      connected = true;
      return {
        ok: true,
        accepted,
        endpoint: {
          httpsOrigin: bridgeOriginFromSocketUrl(binding.socketUrl),
          expectedSpkiB64: binding.tlsSpkiSha256B64,
        },
        expiresAt,
        authorized,
      };
    } catch (error) {
      if (error instanceof BridgeUpgradeUnavailable && preparingCurrent()) {
        unavailable = error;
        this.deferUpgrade(subject, generation, error, started, previous, unused,
          reusedLease && previous ? previous.unusedUntil : started + UNUSED_LEASE_WINDOW_MS);
        return rejected({ ok: false, error: "connection-unavailable", code: error.code, status: 503,
          retryAfterMs: error.retryAfterMs, authorityRefreshing: error.authorityRefreshing });
      }
      return failed(platformExceptionCode(error) ?? "connection-unavailable");
    } finally {
      stages[stage] = platformElapsedMs(stageStarted);
      account.recordConnectionDiagnostic({ path: "mobile/v3 connect", durationMs: platformElapsedMs(started), stages, trust,
        ...(unavailable && { retryAfterMs: unavailable.retryAfterMs, authorityRefreshing: unavailable.authorityRefreshing,
          failures: (previous?.failures ?? 0) + 1 }),
        ...(reusedLease && { reusedLease }),
        ...(connected && previous && { recoveryMs: platformElapsedMs(previous.started), failures: previous.failures }),
        outcome: connected ? "connected" : controller.signal.aborted ? "cancelled" : "failed", code: failureCode }, generation);
    }
  }

  subject(hostId: string, registrationId: string): PlatformConnectionSubject | null {
    const { account, platformId, platformOrigin, verifiedRegistration } = this.options;
    const session = account.getAuthorizedSession();
    const registration = verifiedRegistration?.();
    if (!session || (verifiedRegistration && registration?.registrationId !== registrationId)) return null;
    return { platformId, platformOrigin, accountId: session.accountId, loginSessionId: session.loginSessionId,
      registrationId, registrationEpoch: registration?.epoch ?? 0, hostId,
      deviceId: session.deviceId, deviceKeyFingerprint: session.deviceKeyFingerprint };
  }

  currentSubject(subject: PlatformConnectionSubject): boolean {
    const current = this.subject(subject.hostId, subject.registrationId);
    return current !== null && current.loginSessionId === subject.loginSessionId && current.accountId === subject.accountId
      && current.registrationEpoch === subject.registrationEpoch && current.deviceId === subject.deviceId
      && current.deviceKeyFingerprint === subject.deviceKeyFingerprint
      && this.options.account.getDeviceId() === subject.deviceId && this.options.account.getDeviceKeyFingerprint() === subject.deviceKeyFingerprint;
  }
}
