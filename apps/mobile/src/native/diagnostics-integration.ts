/** Bootstrap-only projections. Diagnostics never receives store snapshots, frame bodies or IDs. */
import type { DiagnosticsRuntime } from "../contracts/diagnostics.ts";
import type { DshMobileNativeApi } from "../../modules/dsh-mobile-native/index.ts";
import type { ControlService } from "../device/control-service.ts";
import { createDiagnosticsRuntime } from "../diagnostics/runtime.ts";

/**
 * Managed-mode diagnostics: there is no host socket any more, so the runtime
 * projects only what the App itself owns — native system facts, the phone device
 * control service and its own lifecycle events.
 */
export function createAppDiagnostics(options: {
  appVersion?: string;
  appVersionCode?: number;
  control: Pick<ControlService, "snapshot" | "subscribe">;
  native: DshMobileNativeApi;
  /** Latest mobile/v3 dial. Omitted fields stay unknown; free-form errors are not accepted. */
  connectionFacts?: () => unknown;
}): DiagnosticsRuntime {
  const { native, control } = options;
  const runtime = createDiagnosticsRuntime({
    getFacts: () => ({
      app: {
        ...(options.appVersion === undefined ? {} : { version: options.appVersion }),
        ...(options.appVersionCode === undefined ? {} : { buildVersionCode: options.appVersionCode }),
        platform: "android" as const,
      },
      ...(options.connectionFacts ? { connection: options.connectionFacts() } : {}),
    }),
    readSources: {
      ...(typeof native.diagnosticsGetSystemFacts === "function" ? { system: () => native.diagnosticsGetSystemFacts!() } : {}),
      control: async () => {
        const value = await control.snapshot();
        return {
          supported: true,
          sourceCount: value.sources.length,
          taskCount: value.tasks.length,
          activeTaskCount: value.tasks.filter((task) => !["succeeded", "failed", "cancelled", "expired"].includes(task.state)).length,
          pendingRequestCount: value.requests.filter((request) => request.state === "pending").length,
          resourceCount: value.resources.length,
          operationCount: value.operations.length,
        };
      },
    },
    ...(typeof native.diagnosticsPrepare === "function" && typeof native.diagnosticsExport === "function" ? {
      native: { prepare: () => native.diagnosticsPrepare!(), export: (json: string) => native.diagnosticsExport!(json) },
    } : {}),
  });
  const cleanups = [control.subscribe(event => {
    runtime.record({ category: "control", code: event.kind === "operation" ? "operation" : "phase",
      phase: event.state, effect: event.operation?.effect, verification: event.operation?.verification,
      generation: event.generation });
  })];
  const dispose = runtime.dispose.bind(runtime);
  runtime.dispose = () => { for (const unsubscribe of cleanups.splice(0)) unsubscribe(); dispose(); };
  runtime.record({ category: "lifecycle", code: "start" });
  return runtime;
}
