import { b64urlEncode } from "@dsh-mobile/protocol";

/** Authenticated runtime identity; connection generation is a separate callback fence. */
export interface HostRuntimeScope {
  hostId: string;
  bindingId: string;
  hostBootId: string;
  /** Optional S2 account context, supplied by the authenticated client. */
  accountId?: string;
}

export function hostRuntimeScopeKey(scope: HostRuntimeScope): string {
  return JSON.stringify([scope.hostId, scope.bindingId, scope.hostBootId, scope.accountId ?? null]);
}

/** No host-only fallback: a replacement binding starts with its own preference. */
export function presetPreferenceKey(scope: Pick<HostRuntimeScope, "hostId" | "bindingId">): string {
  const identity = b64urlEncode(new TextEncoder().encode(JSON.stringify([scope.hostId, scope.bindingId])));
  return `dsh-mobile.create-preset.v2.${identity}`;
}
