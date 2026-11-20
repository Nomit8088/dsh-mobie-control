package dev.dshmobile.nativemod

/**
 * Phase C — item 19: headless / cold-start startup fence (main design §9, §19 /
 * scenario §525).
 *
 * A headless task, a cold-start activity intent or a PendingIntent delivered after
 * the process was killed must NOT bring up current-account business, read current
 * credentials, or run an old action merely because the OS queued a callback. This
 * object is the pure decision that runs BEFORE any of that, and it is usable
 * without the JS runtime having started.
 *
 * Covered failure windows (all map to [Outcome.FENCE] — do nothing, stay inert):
 *  - JS-not-started: the process has no active fence yet (`activeFence == null`).
 *  - process-killed: the payload carries an older connection/task generation.
 *  - crash-during-logout: the durable retired marker (or cleared active scope) is
 *    observed before the payload is trusted.
 *  - key-loss failure: credentials are unreadable (`credentialsAvailable == false`);
 *    we fence instead of reading new credentials to satisfy a stale action.
 *  - lock/unlock: a user-presence action is deferred while the device is locked.
 *  - reboot recovery: the payload's boot id differs from the current boot id.
 *
 * A genuine fresh user-initiated start (no notification/task payload) is never
 * fenced. This object holds no state and performs no I/O.
 */
internal object PlatformHeadlessFence {
    /** Where the startup request came from. */
    enum class Origin { FRESH_START, COLD_START, HEADLESS_TASK, NOTIFICATION_ACTION, BOOT_RECOVERY }

    enum class Outcome { PROCEED, FENCE }

    data class Input(
        val origin: Origin,
        /** Scope carried by the intent/notification/task; null for a user fresh start. */
        val incomingScope: PlatformNotificationActionPolicy.Scope?,
        val incomingFence: PlatformNotificationActionPolicy.Fence?,
        /** Durable active scope; null when logged out or not yet loaded. */
        val activeScope: PlatformNotificationActionPolicy.Scope?,
        /** Current process fence; null when the JS runtime has not started this boot. */
        val activeFence: PlatformNotificationActionPolicy.Fence?,
        val retiredScopeKeys: Set<String>,
        /** Boot id of the CURRENT process. */
        val bootId: String,
        /** False when keystore/key material cannot be read (key-loss failure). */
        val credentialsAvailable: Boolean = true,
        val deviceLocked: Boolean = false,
        /** True when the action needs user presence (approve / reply), not just open. */
        val actionRequiresUserPresence: Boolean = false,
    )

    data class Decision(val outcome: Outcome, val reason: String) {
        val fenced: Boolean get() = outcome == Outcome.FENCE
    }

    fun fence(reason: String): Decision = Decision(Outcome.FENCE, reason)
    fun proceed(reason: String): Decision = Decision(Outcome.PROCEED, reason)

    /**
     * Decide whether a startup payload may proceed. FENCE means: do not start
     * account business, do not read credentials, do not run the action. Order is
     * deliberate and matches [PlatformNotificationActionPolicy.mayExecute].
     */
    fun decide(input: Input): Decision {
        // No payload at all => a normal user launch of the app shell; never fenced.
        if (input.incomingScope == null && input.incomingFence == null) return if (input.origin == Origin.FRESH_START) proceed("fresh-start") else fence("invalid")
        // Payload references a scope but there is no live active scope this boot.
        if (input.activeScope == null || input.activeFence == null) return fence("no-active-scope")
        val incomingScope = input.incomingScope ?: return fence("invalid")
        if (!PlatformNotificationActionPolicy.isValidScope(incomingScope)) return fence("invalid")
        if (input.retiredScopeKeys.contains(PlatformNotificationActionPolicy.scopeKey(incomingScope))) return fence("retired")
        if (!PlatformNotificationActionPolicy.scopeMatches(input.activeScope, incomingScope)) return fence("scope-mismatch")
        // Reboot recovery: a payload minted on a previous boot is stale.
        val incomingFence = input.incomingFence ?: return fence("invalid")
        if (incomingFence.bootId != input.bootId) return fence("stale-boot")
        // Process kill / JS-not-started: the just-started process has fresh generations.
        if (incomingFence.connectionGeneration != input.activeFence.connectionGeneration ||
            incomingFence.taskGeneration != input.activeFence.taskGeneration
        ) {
            return fence("stale-generation")
        }
        // Never read credentials to satisfy an action when the key material is gone.
        if (!input.credentialsAvailable) return fence("key-loss")
        // Defer user-presence actions until the device is unlocked.
        if (input.deviceLocked && input.actionRequiresUserPresence) return fence("locked")
        return proceed("current")
    }

    /** Load the durable retired markers first, then decide. Safe across cold starts. */
    fun decideWithInbox(inbox: PlatformNotificationInbox, input: Input): Decision =
        decide(input.copy(retiredScopeKeys = inbox.retiredScopeKeys()))

    /** Durable install state as seen by a background/cold-start service entry point. */
    enum class ConfigMarker { UNCONFIGURED, CONFIGURED, UNREADABLE, FUTURE }

    /**
     * Inputs for the service (CetusBackgroundService) startup fence. Unlike [Input] this
     * carries the [ConfigMarker] and a caller-computed [bindingFreshThisBoot] flag (from
     * the device boot signature), so:
     *  - an unconfigured install cannot authorize background work;
     *  - a configured install fences an UNTAGGED task (no scope/fence extras) instead of
     *    silently launching/reading current credentials;
     *  - unreadable / future-schema marker states fail closed;
     *  - "current boot" comes from the device, never from an intent extra.
     */
    data class ServiceStart(
        val marker: ConfigMarker,
        /** Caller-derived: active binding was written on the CURRENT device boot. */
        val bindingFreshThisBoot: Boolean,
        val incomingScope: PlatformNotificationActionPolicy.Scope?,
        val incomingFence: PlatformNotificationActionPolicy.Fence?,
        val activeScope: PlatformNotificationActionPolicy.Scope?,
        val activeFence: PlatformNotificationActionPolicy.Fence?,
        val retiredScopeKeys: Set<String>,
        val credentialsAvailable: Boolean = true,
        val deviceLocked: Boolean = false,
        val actionRequiresUserPresence: Boolean = false,
    )

    /**
     * Decision for a service/headless start. FENCE means: do not bring up business, do
     * not read current credentials, do not run the task.
     */
    fun decideServiceStart(start: ServiceStart): Decision {
        when (start.marker) {
            ConfigMarker.UNCONFIGURED -> return fence("unconfigured")
            ConfigMarker.UNREADABLE -> return fence("marker-unreadable")
            ConfigMarker.FUTURE -> return fence("future-schema")
            ConfigMarker.CONFIGURED -> Unit
        }
        // Configured install: an untagged stale task must NOT fall back to legacy launch.
        if (start.incomingScope == null && start.incomingFence == null) return fence("untagged-when-configured")
        // Persisted binding from a previous boot cannot authorize this boot's task.
        if (!start.bindingFreshThisBoot) return fence("stale-boot")
        return decide(
            Input(
                origin = Origin.HEADLESS_TASK,
                incomingScope = start.incomingScope,
                incomingFence = start.incomingFence,
                activeScope = start.activeScope,
                activeFence = start.activeFence,
                retiredScopeKeys = start.retiredScopeKeys,
                // Compare the payload's boot id against the DURABLE current-boot binding.
                bootId = start.activeFence?.bootId ?: "",
                credentialsAvailable = start.credentialsAvailable,
                deviceLocked = start.deviceLocked,
                actionRequiresUserPresence = start.actionRequiresUserPresence,
            )
        )
    }

    /**
     * A crash during logout leaves the scope retired iff the durable marker was
     * written before the crash — which is exactly why retirement writes it first.
     */
    fun retirementSurvivesCrash(markerWritten: Boolean): Boolean = markerWritten

    /** Durable install state as seen by the notification capability gate. */
    enum class NotificationGateMarker { UNCONFIGURED, CONFIGURED, UNREADABLE, FUTURE }

    /**
     * Decide whether a NEW notification capability may be minted (CetusNotifications.show).
     * FENCE means: do not show, do not create a PendingIntent/inbox record. Checked even
     * when no active scope is bound, so a configured install can never mint an unscoped
     * action or one from a previous boot.
     *
     * The scope/fence MUST come from the accepted producer and be carried on the notification
     * payload ([inputHasScope]); the native layer never fills it in from its own environment.
     * [inputMatchesActive] is whether the carried scope equals the durable active binding, so a
     * producer that has switched accounts cannot attribute a new notification to a stale scope.
     */
    fun decideShow(
        marker: NotificationGateMarker,
        hasActiveScope: Boolean,
        hasActiveFence: Boolean,
        bindingFresh: Boolean,
        inputHasScope: Boolean,
        inputMatchesActive: Boolean,
    ): Decision = when {
        marker == NotificationGateMarker.UNCONFIGURED -> fence("unconfigured")
        marker == NotificationGateMarker.UNREADABLE -> fence("marker-unreadable")
        marker == NotificationGateMarker.FUTURE -> fence("future-schema")
        // A configured install must never mint a capability with no source scope tag.
        marker == NotificationGateMarker.CONFIGURED && !inputHasScope -> fence("untagged-when-configured")
        marker == NotificationGateMarker.CONFIGURED && !hasActiveScope -> fence("configured-no-scope")
        hasActiveScope && !hasActiveFence -> fence("missing-fence")
        hasActiveScope && !bindingFresh -> fence("stale-boot")
        inputHasScope && !inputMatchesActive -> fence("scope-mismatch")
        hasActiveScope -> proceed("current")
        inputHasScope -> fence("no-active-scope")
        else -> fence("configured-no-scope")
    }

    /**
     * Decide whether a delivered action may run (CetusNotifications.receive). FENCE means
     * drop — no wake of current-account business, no credentials, no stale action. Called
     * even when no active scope is bound so a configured-install token still fails closed.
     */
    fun decideReceive(
        marker: NotificationGateMarker,
        hasActiveScope: Boolean,
        hasActiveFence: Boolean,
        bindingFresh: Boolean,
        recordHasScope: Boolean,
        recordBootMatchesCurrent: Boolean,
        policyAllows: Boolean,
        sessionRetired: Boolean = false,
    ): Decision = when {
        marker == NotificationGateMarker.UNCONFIGURED -> fence("unconfigured")
        marker == NotificationGateMarker.UNREADABLE -> fence("marker-unreadable")
        marker == NotificationGateMarker.FUTURE -> fence("future-schema")
        sessionRetired -> fence("session-retired")
        hasActiveScope -> when {
            !hasActiveFence -> fence("missing-fence")
            !bindingFresh -> fence("stale-boot")
            !recordHasScope -> fence("untagged-when-configured")
            !recordBootMatchesCurrent -> fence("stale-boot")
            !policyAllows -> fence("policy")
            else -> proceed("current")
        }
        marker == NotificationGateMarker.CONFIGURED -> fence("configured-no-scope")
        else -> fence("configured-no-scope")
    }

    /**
     * Decide whether a QUEUED action may be handed to the JS runtime on drain. Same rules
     * as [decideReceive], plus: global lifecycle events (stop background / stop phone
     * control) always pass, and a cross-boot token is dropped even for a legacy install.
     */
    fun decideFeedDrained(
        marker: NotificationGateMarker,
        lifecycle: Boolean,
        hasActiveScope: Boolean,
        hasActiveFence: Boolean,
        bindingFresh: Boolean,
        actionHasScope: Boolean,
        actionBootMatchesCurrent: Boolean,
        policyAllows: Boolean,
        sessionRetired: Boolean = false,
    ): Decision {
        if (sessionRetired) return fence("session-retired")
        if (lifecycle) return proceed("lifecycle")
        if (marker == NotificationGateMarker.UNREADABLE) return fence("marker-unreadable")
        if (marker == NotificationGateMarker.FUTURE) return fence("future-schema")
        if (!actionBootMatchesCurrent) return fence("stale-boot")
        if (marker == NotificationGateMarker.UNCONFIGURED) return fence("unconfigured")
        return when {
            !hasActiveScope -> fence("configured-no-scope")
            !hasActiveFence -> fence("missing-fence")
            !bindingFresh -> fence("stale-boot")
            !actionHasScope -> fence("untagged-when-configured")
            !policyAllows -> fence("policy")
            else -> proceed("current")
        }
    }
}
