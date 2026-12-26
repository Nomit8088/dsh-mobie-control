import type { BotLocalReviewState, BotNodePolicySnapshot } from "@dsh-mobile/protocol";
import type { BotAdmissionController } from "./admission.ts";
import type { LocalReviewClient, LocalReviewHandle } from "./local-review/index.ts";

/** A healthy local service cannot authorize its own use or renew a control lease. */
export class LocalReviewAccess {
  constructor(
    private readonly admission: Pick<BotAdmissionController, "loadFreshPolicy" | "autoReviewStage">,
    private readonly synchronized: (policy: BotNodePolicySnapshot) => boolean,
    private readonly client?: Pick<LocalReviewClient, "ready" | "bind">,
  ) {}

  private resolve(accountId: string) {
    const fresh = this.admission.loadFreshPolicy();
    if (!fresh.ok || !this.synchronized(fresh.policy)) return { state: "unknown" } as const;
    const policy = fresh.policy;
    const settings = policy.localReview;
    if (!settings?.enabled || !settings.reviewerKey) return { state: "disabled" } as const;
    if (policy.nodeApproval !== "approved" || policy.nodeStatus !== "enabled" || !this.admission.autoReviewStage(accountId)
      || !settings.accountIds.includes(accountId)) return { state: "unauthorized" } as const;
    if (!this.client?.ready(settings.reviewerKey)) return { state: "unavailable" } as const;
    return { state: "ready", key: settings.reviewerKey, revision: settings.revision, epoch: policy.nodeEpoch,
      policyRevision: policy.policyRevision } as const;
  }

  state(accountId: string): BotLocalReviewState {
    return this.resolve(accountId).state;
  }

  bind(accountId: string, effectiveModel: string): (LocalReviewHandle & { revision: number }) | undefined {
    const target = this.resolve(accountId);
    if (target.state !== "ready") return;
    const handle = this.client?.bind(target.key, effectiveModel);
    if (!handle || handle.key !== target.key) return;
    let invalid = false;
    const valid = () => {
      if (invalid) return false;
      const live = this.resolve(accountId);
      invalid = live.state !== "ready" || live.key !== target.key || live.revision !== target.revision
        || live.epoch !== target.epoch || live.policyRevision !== target.policyRevision || !handle.valid();
      return !invalid;
    };
    return { key: handle.key, version: handle.version, revision: target.revision, valid,
      generate: input => {
        if (!valid()) throw new Error("Local review authorization expired");
        return handle.generate(input);
      } };
  }
}
