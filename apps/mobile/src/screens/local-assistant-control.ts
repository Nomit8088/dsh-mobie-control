import type { ModelConfig } from "../agent/models.ts";

/** Image support is declared for an exact route, never inherited by a changed route. */
export function changeModelRoute(config: ModelConfig, patch: Partial<Pick<ModelConfig, "source" | "protocol" | "baseUrl" | "model">>): ModelConfig {
  const changed = Object.entries(patch).some(([key, value]) => value !== config[key as keyof ModelConfig]);
  return { ...config, ...patch, ...(changed ? { inputModalities: ["text"] as Array<"text" | "image"> } : {}) };
}
export function needsLegacyConfirmation(skill: { risk: string; policyManaged?: boolean }): boolean {
  return skill.risk !== "read" && skill.policyManaged !== true;
}
export async function stopLocalAssistant(assistant: { cancel?(reason?: string): Promise<void> }, controller: AbortController | null, reason = "user_cancelled"): Promise<void> {
  // The native/task stop is necessary even when the last model turn already ended.
  const stopping = assistant.cancel?.(reason);
  controller?.abort();
  await stopping;
}
