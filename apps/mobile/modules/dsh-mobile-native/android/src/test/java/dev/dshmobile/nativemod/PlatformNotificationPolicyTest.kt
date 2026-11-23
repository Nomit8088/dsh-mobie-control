package dev.dshmobile.nativemod

private typealias G = PlatformHeadlessFence.NotificationGateMarker

/**
 * Plain-JVM regression for account-scope notification fencing and session revocation.
 *
 * Exercises [PlatformNotificationBindings], the action policy and the headless fence
 * on a plain JVM. Run with `scripts/test-platform-notification.ps1`.
 *
 * What this does NOT cover (device / Android-runtime only): AtomicFile durability
 * across process death, real PendingIntent delivery, actual visible-notification
 * cancel ordering, and reboot/cold-start wiring — those need an installed APK.
 */
object PlatformNotificationPolicyTest {
    private fun ok(name: String, cond: Boolean) {
        if (!cond) throw IllegalStateException("FAIL: $name")
        println("PASS: $name")
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val s = PlatformNotificationActionPolicy.Scope(
            "acc_0123456789abcdef", "h_" + "0".repeat(32),
            "reg_0123456789abcdef", "b_" + "0".repeat(32),
        )
        val sOther = s.copy(bindingId = "b_" + "1".repeat(32))
        val f = PlatformNotificationActionPolicy.Fence("boot-1", 1L, 1L)
        val fGen = f.copy(connectionGeneration = 2L)
        val retired = setOf(PlatformNotificationActionPolicy.scopeKey(s))
        var n = 0

        // ---- mayExecute ----
        ok("mayExecute allow current scope", PlatformNotificationActionPolicy.mayExecute(s, f, s, f, emptySet(), 1000L, 0L) is PlatformNotificationActionPolicy.Decision.Allow); n++
        ok("mayExecute drop stale scope", PlatformNotificationActionPolicy.mayExecute(s, f, sOther, f, emptySet(), 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_SCOPE_MISMATCH)); n++
        ok("mayExecute drop generation mismatch", PlatformNotificationActionPolicy.mayExecute(s, f, s, fGen, emptySet(), 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_GENERATION_MISMATCH)); n++
        ok("mayExecute drop retired", PlatformNotificationActionPolicy.mayExecute(s, f, s, f, retired, 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_RETIRED)); n++
        ok("mayExecute drop expired", PlatformNotificationActionPolicy.mayExecute(s, f, s, f, emptySet(), 10L, 20L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_EXPIRED)); n++
        ok("mayExecute drop no active scope", PlatformNotificationActionPolicy.mayExecute(null, null, s, f, emptySet(), 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_NO_ACTIVE_SCOPE)); n++
        ok("mayExecute drop invalid scope", PlatformNotificationActionPolicy.mayExecute(s, f, s.copy(accountId = "bad"), f, emptySet(), 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_INVALID)); n++
        ok("mayExecute drop null incoming scope", PlatformNotificationActionPolicy.mayExecute(s, f, null, null, emptySet(), 1000L, 0L) == PlatformNotificationActionPolicy.Decision.Drop(PlatformNotificationActionPolicy.REASON_INVALID)); n++

        // ---- headless fence ----
        fun input(
            origin: PlatformHeadlessFence.Origin = PlatformHeadlessFence.Origin.HEADLESS_TASK,
            incS: PlatformNotificationActionPolicy.Scope? = s,
            incF: PlatformNotificationActionPolicy.Fence? = f,
            actS: PlatformNotificationActionPolicy.Scope? = s,
            actF: PlatformNotificationActionPolicy.Fence? = f,
            ret: Set<String> = emptySet(),
            boot: String = "boot-1",
            cred: Boolean = true,
            locked: Boolean = false,
            presence: Boolean = false,
        ) = PlatformHeadlessFence.Input(origin, incS, incF, actS, actF, ret, boot, cred, locked, presence)

        ok("fence fresh start proceeds", PlatformHeadlessFence.decide(input(origin = PlatformHeadlessFence.Origin.FRESH_START, incS = null, incF = null, actS = null, actF = null)).outcome == PlatformHeadlessFence.Outcome.PROCEED); n++
        ok("fence current proceeds", PlatformHeadlessFence.decide(input()).outcome == PlatformHeadlessFence.Outcome.PROCEED); n++
        ok("fence no-active-scope", PlatformHeadlessFence.decide(input(actS = null, actF = null)).reason == "no-active-scope"); n++
        ok("fence retired", PlatformHeadlessFence.decide(input(ret = retired)).reason == "retired"); n++
        ok("fence scope-mismatch", PlatformHeadlessFence.decide(input(incS = sOther)).reason == "scope-mismatch"); n++
        ok("fence reboot stale-boot", PlatformHeadlessFence.decide(input(boot = "boot-2")).reason == "stale-boot"); n++
        ok("fence killed stale-generation", PlatformHeadlessFence.decide(input(incF = fGen)).reason == "stale-generation"); n++
        ok("fence key-loss", PlatformHeadlessFence.decide(input(cred = false)).reason == "key-loss"); n++
        ok("fence locked user-presence", PlatformHeadlessFence.decide(input(locked = true, presence = true)).reason == "locked"); n++
        ok("fence locked open still proceeds", PlatformHeadlessFence.decide(input(locked = true, presence = false)).outcome == PlatformHeadlessFence.Outcome.PROCEED); n++
        ok("retirement survives crash iff marker written", PlatformHeadlessFence.retirementSurvivesCrash(true) && !PlatformHeadlessFence.retirementSurvivesCrash(false)); n++

        // ---- service / headless startup fence (bypass fix) ----
        fun svc(
            marker: PlatformHeadlessFence.ConfigMarker = PlatformHeadlessFence.ConfigMarker.CONFIGURED,
            fresh: Boolean = true,
            incS: PlatformNotificationActionPolicy.Scope? = s,
            incF: PlatformNotificationActionPolicy.Fence? = f,
            actS: PlatformNotificationActionPolicy.Scope? = s,
            actF: PlatformNotificationActionPolicy.Fence? = f,
            ret: Set<String> = emptySet(),
        ) = PlatformHeadlessFence.ServiceStart(marker, fresh, incS, incF, actS, actF, ret)

        ok("service unconfigured untagged fences", PlatformHeadlessFence.decideServiceStart(svc(marker = PlatformHeadlessFence.ConfigMarker.UNCONFIGURED, incS = null, incF = null, actS = null, actF = null)).reason == "unconfigured"); n++
        ok("service configured untagged fences", PlatformHeadlessFence.decideServiceStart(svc(incS = null, incF = null)).reason == "untagged-when-configured"); n++
        ok("service configured tagged fresh current proceeds", PlatformHeadlessFence.decideServiceStart(svc()).reason == "current"); n++
        ok("service configured tagged not-fresh fences stale-boot", PlatformHeadlessFence.decideServiceStart(svc(fresh = false)).reason == "stale-boot"); n++
        ok("service configured tagged stale generation fences", PlatformHeadlessFence.decideServiceStart(svc(incF = fGen)).reason == "stale-generation"); n++
        ok("service configured tagged other scope fences", PlatformHeadlessFence.decideServiceStart(svc(incS = sOther)).reason == "scope-mismatch"); n++
        ok("service configured retired fences", PlatformHeadlessFence.decideServiceStart(svc(ret = retired)).reason == "retired"); n++
        ok("service unreadable marker fences", PlatformHeadlessFence.decideServiceStart(svc(marker = PlatformHeadlessFence.ConfigMarker.UNREADABLE)).reason == "marker-unreadable"); n++
        ok("service future-schema marker fences", PlatformHeadlessFence.decideServiceStart(svc(marker = PlatformHeadlessFence.ConfigMarker.FUTURE)).reason == "future-schema"); n++

        // ---- notification capability gate (show / receive / drain) ----
        // show(marker, hasActiveScope, hasActiveFence, bindingFresh, inputHasScope, inputMatchesActive)
        ok("show unconfigured fenced", PlatformHeadlessFence.decideShow(G.UNCONFIGURED, false, false, false, false, false).reason == "unconfigured"); n++
        ok("show current configured+bound+fresh allowed", PlatformHeadlessFence.decideShow(G.CONFIGURED, true, true, true, true, true).reason == "current"); n++
        ok("show configured untagged input fences", PlatformHeadlessFence.decideShow(G.CONFIGURED, true, true, true, false, false).reason == "untagged-when-configured"); n++
        ok("show configured inbound scope but no active binding fences", PlatformHeadlessFence.decideShow(G.CONFIGURED, false, false, false, true, false).reason == "configured-no-scope"); n++
        ok("show active binding missing fence fences", PlatformHeadlessFence.decideShow(G.CONFIGURED, true, false, true, true, true).reason == "missing-fence"); n++
        ok("show not-fresh fences stale-boot (reboot)", PlatformHeadlessFence.decideShow(G.CONFIGURED, true, true, false, true, true).reason == "stale-boot"); n++
        ok("show input scope != active scope fences", PlatformHeadlessFence.decideShow(G.CONFIGURED, true, true, true, true, false).reason == "scope-mismatch"); n++
        ok("show future marker fences", PlatformHeadlessFence.decideShow(G.FUTURE, true, true, true, true, true).reason == "future-schema"); n++
        ok("show unreadable marker fences", PlatformHeadlessFence.decideShow(G.UNREADABLE, true, true, true, true, true).reason == "marker-unreadable"); n++
        // receive: A->B transition (enqueue under A, active now B) must drop even though an active scope exists
        ok("receive stale scope A->B drops", PlatformHeadlessFence.decideReceive(G.CONFIGURED, true, true, true, true, true, policyAllows = false).reason == "policy"); n++
        ok("receive current configured allowed", PlatformHeadlessFence.decideReceive(G.CONFIGURED, true, true, true, true, true, policyAllows = true).reason == "current"); n++
        ok("receive configured no-active-scope drops (marker check)", PlatformHeadlessFence.decideReceive(G.CONFIGURED, false, false, false, true, true, false).reason == "configured-no-scope"); n++
        ok("receive legacy no-active-scope fenced", PlatformHeadlessFence.decideReceive(G.UNCONFIGURED, false, false, false, false, true, false).reason == "unconfigured"); n++
        ok("receive untagged-when-configured drops", PlatformHeadlessFence.decideReceive(G.CONFIGURED, true, true, true, false, true, false).reason == "untagged-when-configured"); n++
        ok("receive cross-boot drops stale-boot", PlatformHeadlessFence.decideReceive(G.CONFIGURED, true, true, true, true, false, true).reason == "stale-boot"); n++
        ok("receive future marker drops", PlatformHeadlessFence.decideReceive(G.FUTURE, true, true, true, true, true, true).reason == "future-schema"); n++
        // drain
        ok("drain current configured allowed", PlatformHeadlessFence.decideFeedDrained(G.CONFIGURED, false, true, true, true, true, true, true).reason == "current"); n++
        ok("drain A->B action dropped after scope change (policy)", PlatformHeadlessFence.decideFeedDrained(G.CONFIGURED, false, true, true, true, true, true, false).reason == "policy"); n++
        ok("drain configured no-active-scope purges queued old action", PlatformHeadlessFence.decideFeedDrained(G.CONFIGURED, false, false, false, false, true, true, false).reason == "configured-no-scope"); n++
        ok("drain unconfigured fenced", PlatformHeadlessFence.decideFeedDrained(G.UNCONFIGURED, false, false, false, false, false, true, false).reason == "unconfigured"); n++
        ok("drain cross-boot token dropped", PlatformHeadlessFence.decideFeedDrained(G.CONFIGURED, false, true, true, true, true, false, true).reason == "stale-boot"); n++
        ok("drain lifecycle event always allowed", PlatformHeadlessFence.decideFeedDrained(G.CONFIGURED, true, false, false, false, false, false, false).reason == "lifecycle"); n++
        ok("drain future marker drops", PlatformHeadlessFence.decideFeedDrained(G.FUTURE, false, true, true, true, true, true, true).reason == "future-schema"); n++

        // A revocation on the current connection targets B/S, not B/T or any older/newer producer.
        fun revoked(scope: PlatformNotificationActionPolicy.Scope?, fence: PlatformNotificationActionPolicy.Fence?, sessionId: String?) =
            PlatformNotificationActionPolicy.matchesSession(s, f, "S", scope, fence, sessionId)
        ok("D revocation matches B/S in its producer generation", revoked(s, f, "S")); n++
        ok("D revocation preserves B/T", !revoked(s, f, "T")); n++
        ok("D revocation preserves another binding and account", !revoked(sOther, f, "S") &&
            !revoked(s.copy(accountId = "acc_fedcba9876543210"), f, "S")); n++
        ok("D revocation does not target scope-less or session-less events", !revoked(null, null, "S") && !revoked(s, f, null)); n++
        ok("D revocation cannot target an S notification after regrant", !revoked(s, fGen, "S")); n++
        ok("D revocation also matches boot and task generations", !revoked(s, f.copy(bootId = "boot-2"), "S") &&
            !revoked(s, f.copy(taskGeneration = 2L), "S")); n++

        fun receive(sessionId: String) = PlatformHeadlessFence.decideReceive(
            G.CONFIGURED, true, true, true, true, true, policyAllows = true, sessionRetired = revoked(s, f, sessionId),
        )
        fun drain(active: PlatformNotificationActionPolicy.Fence, incoming: PlatformNotificationActionPolicy.Fence, sessionId: String) =
            PlatformHeadlessFence.decideFeedDrained(
                G.CONFIGURED, false, true, true, true, true, true,
                policyAllows = PlatformNotificationActionPolicy.mayExecute(s, active, s, incoming, emptySet(), 1000L, 0L) is
                    PlatformNotificationActionPolicy.Decision.Allow,
                sessionRetired = active == f && revoked(s, incoming, sessionId),
            )
        ok("D receiver drops before emitting a revoked session action despite a valid scope", receive("S").reason == "session-retired"); n++
        ok("D receiver preserves an unrelated current session", receive("T").reason == "current"); n++
        ok("D drain dismisses the revoked session before delivery to JS", drain(f, f, "S").reason == "session-retired"); n++
        ok("D drain preserves an unrelated current session", drain(f, f, "T").reason == "current"); n++
        ok("D drain cannot send an old S action to a fresh S generation", drain(fGen, f, "S").fenced); n++
        ok("D drain allows an S action minted on the fresh S generation", drain(fGen, fGen, "S").reason == "current"); n++

        // Exercise the same process-local registry used by the inbox and service.
        val bindings = PlatformNotificationBindings()
        val secondHost = s.copy(hostId = "h_" + "f".repeat(32), bindingId = "b_" + "f".repeat(32))
        val nextFence = fGen.copy(connectionGeneration = 3L)
        ok("a fresh process starts with no authoritative notification binding", bindings.get(s) == null); n++
        ok("legacy binding cannot accumulate multiple scopes", bindings.bind(s, f, null) &&
            bindings.bind(secondHost, f, null) && bindings.get(s) == null && bindings.single()?.scope == secondHost); n++
        ok("enabling login-managed mode immediately clears legacy binding", bindings.setLogin("login-a") && bindings.get(secondHost) == null); n++
        ok("an installed login key alone does not authorize service reuse", bindings.matchesLogin("login-a") && !bindings.hasVerifiedLogin("login-a")); n++
        ok("legacy or stale login key cannot bind in managed mode", !bindings.bind(s, fGen, null) &&
            !bindings.bind(s, fGen, "stale")); n++
        ok("same-login known scopes keep independent exact fences", bindings.bind(s, fGen, "login-a") &&
            bindings.bind(secondHost, nextFence, "login-a") && bindings.get(s)?.fence == fGen &&
            bindings.get(secondHost)?.fence == nextFence && bindings.single() == null); n++
        ok("managed login refuses cross-account, registration, and runtime boot", !bindings.bind(sOther.copy(accountId = "acc_fedcba9876543210"), fGen, "login-a") &&
            !bindings.bind(sOther.copy(registrationId = "reg_fedcba9876543210"), fGen, "login-a") &&
            !bindings.bind(sOther, fGen.copy(bootId = "boot-2"), "login-a")); n++
        ok("an idempotent login update preserves existing bindings", !bindings.setLogin("login-a") && bindings.get(s)?.fence == fGen); n++
        bindings.remove(s, f)
        ok("stale unbind preserves a newer fence", bindings.get(s)?.fence == fGen); n++
        bindings.remove(s, fGen)
        bindings.remove(secondHost, nextFence)
        ok("a network disconnect fences both producers and keeps a verified service login", bindings.get(s) == null &&
            bindings.get(secondHost) == null && bindings.hasVerifiedLogin("login-a")); n++
        bindings.retire(s)
        ok("one explicit retirement preserves another verified scope", bindings.hasVerifiedLogin("login-a")); n++
        bindings.retire(secondHost)
        ok("scope retirement leaves only the verified registration available for service retry", bindings.hasVerifiedLogin("login-a") &&
            bindings.get(s) == null && bindings.get(secondHost) == null); n++
        var recoveryAttempts = 0
        ok("a late old fence is rejected before tombstone clearance", !bindings.bind(s, fGen, "login-a") { recoveryAttempts++; true } &&
            recoveryAttempts == 0 && bindings.latestFence(s) == fGen); n++
        ok("failed durable regrant never installs a binding", !bindings.bind(s, nextFence, "login-a") { false } && bindings.get(s) == null); n++
        ok("new generation can be installed after verified durable regrant", bindings.bind(s, nextFence, "login-a") { recoveryAttempts++; true } &&
            recoveryAttempts == 1 && bindings.get(s)?.fence == nextFence && bindings.hasVerifiedLogin("login-a")); n++
        ok("regrant comparison rejects equal or older generations for same boot", !PlatformNotificationBindings.isAfter(nextFence, nextFence) &&
            !PlatformNotificationBindings.isAfter(fGen, nextFence) && PlatformNotificationBindings.isAfter(nextFence, fGen)); n++
        ok("a fresh runtime boot can supersede a prior durable fence", PlatformNotificationBindings.isAfter(f.copy(bootId = "boot-2"), nextFence)); n++
        ok("same-account relogin synchronously clears all prior scopes and service authorization", bindings.setLogin("login-b") &&
            bindings.get(s) == null && bindings.get(secondHost) == null && !bindings.hasVerifiedLogin("login-a") && !bindings.hasVerifiedLogin("login-b")); n++
        ok("relogin blocks both stale key and same-process fence reuse", !bindings.bind(s, nextFence.copy(connectionGeneration = 4L), "login-a") &&
            !bindings.bind(s, nextFence, "login-b")); n++
        ok("logout blocks new scoped binds immediately", bindings.setLogin(null) && !bindings.matchesLogin("login-b") &&
            !bindings.bind(s, nextFence.copy(connectionGeneration = 4L), "login-b")); n++
        val prefix = PlatformNotificationBindings.tagPrefix(s)
        val tag = PlatformNotificationBindings.tagPrefix(s, nextFence) + "repeated-event-id"
        ok("same event ID is isolated by scope and fence cleanup prefixes", tag.startsWith(prefix) &&
            !tag.startsWith(PlatformNotificationBindings.tagPrefix(secondHost)) && !tag.startsWith(PlatformNotificationBindings.tagPrefix(s, fGen))); n++

        println("ALL PASS ($n checks)")
    }
}
