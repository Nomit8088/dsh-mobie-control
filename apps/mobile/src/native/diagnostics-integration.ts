/** Bootstrap-only projections. Diagnostics never receives store snapshots, frame bodies or IDs. */
import type { AppClient, ClientEvents, RpcDiagnostic } from "../contracts/client.ts";
import type { ConnectionPhase, HostStore } from "../contracts/host.ts";
import type { NotificationRuntime } from "../contracts/notifications.ts";
import type { DiagnosticsRuntime } from "../contracts/diagnostics.ts";
import type { DshMobileNativeApi } from "../../modules/dsh-mobile-native/index.ts";
import type { ControlService } from "../device/control-service.ts";
import { createDiagnosticsRuntime } from "../diagnostics/runtime.ts";

export function diagnosticPhase(phase: ConnectionPhase): string {
  switch (phase.kind) {
    case "handshaking": return "authenticating";
    case "reconnecting": return "recovering";
    case "fatal": return "failed";
    default: return phase.kind;
  }
}

export function diagnosticClientEvents(runtime: DiagnosticsRuntime, scope: "primary" | "background"): Partial<ClientEvents> {
  return {
    onConnectionDiagnostic(value) { runtime.record({ category: "connection", code: "network", scope,
      transport: value.transport, connectDurationMs: value.connectDurationMs,
      roundTripMs: value.roundTripMs, fallbackReason: value.fallbackReason }); },
    onPhase(phase) { runtime.record({ category: "connection", code: "phase", scope, phase: diagnosticPhase(phase),
      ...(phase.kind === "ready" ? { generation: phase.generation } : {}) }); },
    onBye() { runtime.record({ category: "connection", code: "closed", scope }); },
    onResyncRequired() { runtime.record({ category: "connection", code: "resync", scope }); },
    onAssistantRebaseline() { runtime.record({ category: "connection", code: "resync", scope }); },
    onRpcDiagnostic(value: RpcDiagnostic) { runtime.record({ category: "rpc", code: "settled", scope,
      stage: value.stage, dispatchState: value.dispatchState, durationMs: value.elapsedMs, queueCount: value.queued,
      inFlight: value.inFlight, resultCode: value.code, outcome: value.outcome }); },
  };
}

/** Adds metadata taps without replacing the notification supervisor's callbacks. */
export function observeDiagnosticClient(events: ClientEvents, runtime: DiagnosticsRuntime): ClientEvents {
  const tap = diagnosticClientEvents(runtime, "background");
  return { ...events,
    onConnectionDiagnostic(value) { tap.onConnectionDiagnostic?.(value); events.onConnectionDiagnostic?.(value); },
    onPhase(value) { tap.onPhase?.(value); events.onPhase(value); },
    onBye(value) { tap.onBye?.(value); events.onBye?.(value); },
    onResyncRequired(session, reason) { tap.onResyncRequired?.(session, reason); events.onResyncRequired(session, reason); },
    onAssistantRebaseline(session, attempt, reason) { tap.onAssistantRebaseline?.(session, attempt, reason); events.onAssistantRebaseline(session, attempt, reason); },
    onRpcDiagnostic(value) { tap.onRpcDiagnostic?.(value); events.onRpcDiagnostic?.(value); },
  };
}

export function createAppDiagnostics(options: {
  client: AppClient; hostStore: HostStore; appVersion: string;
  control: Pick<ControlService, "snapshot" | "subscribe">;
  notifications?: NotificationRuntime; native: DshMobileNativeApi;
  subscribePrimary(handlers: Partial<ClientEvents>): () => void;
}): DiagnosticsRuntime {
  const { client, native, notifications, control } = options;
  const runtime = createDiagnosticsRuntime({
    getFacts: async () => {
      const hosts = await options.hostStore.list();
      const phase = client.phase;
      return { app: { version: options.appVersion, platform: "android" },
        connection: { phase: diagnosticPhase(phase), ...(phase.kind === "ready" ? { generation: phase.generation,
            transport: client.connectionDiagnostics?.transport, connectDurationMs: client.connectionDiagnostics?.connectDurationMs,
            roundTripMs: client.connectionDiagnostics?.roundTripMs, fallbackReason: client.connectionDiagnostics?.fallbackReason } : {}),
          pairedCount: hosts.length, readyCount: notifications ? notifications.snapshot().hosts.filter(host => host.connected).length : Number(phase.kind === "ready") } };
    },
    readSources: {
      ...(typeof native.diagnosticsGetSystemFacts === "function" ? { system: () => native.diagnosticsGetSystemFacts!() } : {}),
      ...(notifications ? { notifications: () => {
        const value = notifications.snapshot();
        const channels = value.channels === undefined ? undefined : Object.values(value.channels);
        return { supported: value.supported, permissionGranted: value.permissionGranted, backgroundRunning: value.backgroundRunning,
          backgroundRestricted: value.backgroundRestricted, batteryOptimizationIgnored: value.batteryOptimizationIgnored,
          enabledHostCount: value.hosts.filter(host => host.messages || host.background).length,
          connectedHostCount: value.hosts.filter(host => host.connected).length, suspendedHostCount: value.hosts.filter(host => host.suspended).length,
          ...(channels ? { enabledChannelCount: channels.filter(Boolean).length, disabledChannelCount: channels.filter(value => !value).length } : {}) };
      } } : {}),
      control: async () => {
        const value = await control.snapshot();
        return { supported: true, sourceCount: value.sources.length, taskCount: value.tasks.length,
          activeTaskCount: value.tasks.filter(task => !["succeeded", "failed", "cancelled", "expired"].includes(task.state)).length,
          pendingRequestCount: value.requests.filter(request => request.state === "pending").length,
          resourceCount: value.resources.length, operationCount: value.operations.length };
      },
    },
    ...(typeof native.diagnosticsPrepare === "function" && typeof native.diagnosticsExport === "function" ? {
      native: { prepare: () => native.diagnosticsPrepare!(), export: (json: string) => native.diagnosticsExport!(json) },
    } : {}),
  });
  const cleanups = [options.subscribePrimary(diagnosticClientEvents(runtime, "primary")), control.subscribe(event => {
    runtime.record({ category: "control", code: event.kind === "operation" ? "operation" : "phase",
      phase: event.state, effect: event.operation?.effect, verification: event.operation?.verification,
      generation: event.generation });
  })];
  if (notifications) cleanups.push(notifications.subscribe(() => {
    const value = notifications.snapshot();
    runtime.record({ category: "notification", code: "background", phase: value.backgroundRunning ? "running" : "stopped",
      count: value.hosts.filter(host => host.connected).length });
  }));
  const dispose = runtime.dispose.bind(runtime);
  runtime.dispose = () => { for (const unsubscribe of cleanups.splice(0)) unsubscribe(); dispose(); };
  runtime.record({ category: "lifecycle", code: "start" });
  return runtime;
}
