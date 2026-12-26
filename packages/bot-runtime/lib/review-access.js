/** A healthy local service cannot authorize its own use or renew a control lease. */
export class LocalReviewAccess {
    admission;
    synchronized;
    client;
    constructor(admission, synchronized, client) {
        this.admission = admission;
        this.synchronized = synchronized;
        this.client = client;
    }
    resolve(accountId) {
        const fresh = this.admission.loadFreshPolicy();
        if (!fresh.ok || !this.synchronized(fresh.policy))
            return { state: "unknown" };
        const policy = fresh.policy;
        const settings = policy.localReview;
        if (!settings?.enabled || !settings.reviewerKey)
            return { state: "disabled" };
        if (policy.nodeApproval !== "approved" || policy.nodeStatus !== "enabled" || !this.admission.autoReviewStage(accountId)
            || !settings.accountIds.includes(accountId))
            return { state: "unauthorized" };
        if (!this.client?.ready(settings.reviewerKey))
            return { state: "unavailable" };
        return { state: "ready", key: settings.reviewerKey, revision: settings.revision, epoch: policy.nodeEpoch,
            policyRevision: policy.policyRevision };
    }
    state(accountId) {
        return this.resolve(accountId).state;
    }
    bind(accountId, effectiveModel) {
        const target = this.resolve(accountId);
        if (target.state !== "ready")
            return;
        const handle = this.client?.bind(target.key, effectiveModel);
        if (!handle || handle.key !== target.key)
            return;
        let invalid = false;
        const valid = () => {
            if (invalid)
                return false;
            const live = this.resolve(accountId);
            invalid = live.state !== "ready" || live.key !== target.key || live.revision !== target.revision
                || live.epoch !== target.epoch || live.policyRevision !== target.policyRevision || !handle.valid();
            return !invalid;
        };
        return { key: handle.key, version: handle.version, revision: target.revision, valid,
            generate: input => {
                if (!valid())
                    throw new Error("Local review authorization expired");
                return handle.generate(input);
            } };
    }
}
