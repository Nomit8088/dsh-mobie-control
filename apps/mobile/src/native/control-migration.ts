/** Upgrade barrier: retain directory metadata, invalidate source-less v1 authority. */
import type { DeviceAuthorization } from "../device/authorization.ts";
import type { FilePolicyStore } from "../device/file-policy.ts";
export async function invalidateLegacyControlAuthority(authorization: Pick<DeviceAuthorization, "revoke">, files: Pick<FilePolicyStore, "saveTickets">): Promise<void> {
  // These keys are understood by old builds, so rollback does not reactivate old consent.
  // Persist failures stop initialization; no old ticket is reinterpreted as a v2 grant.
  await authorization.revoke();
  await files.saveTickets([]);
}
