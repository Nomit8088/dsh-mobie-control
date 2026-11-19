package dev.dshmobile.nativemod

/**
 * Phase C — item 19: pure policy for platform-scoped notification action
 * retirement (docs/gateway/plans/unified-platform-user-permissions.md §9, §19).
 *
 * This is the native twin of the JS pure policy in
 * apps/mobile/src/native/platform-notification-runtime.ts. Both must return the
 * same allow/drop decision for the same inputs, so it lives in a side-effect-free
 * object with no Android imports and can be reasoned about (and, once a JVM test
 * source set exists, unit-tested) in isolation.
 *
 * Security invariant: a click / reply / approve action that arrives from a
 * PendingIntent may run ONLY when an active scope exists, the incoming durable
 * scope matches it, the transient generation matches, the scope is not retired and
 * the action is not expired. Every other case drops — and a drop must never wake
 * current-account business, read new credentials, or run the stale action.
 */
internal object PlatformNotificationActionPolicy {
    /** Bumped only when the persisted notification/action envelope layout changes. */
    const val SCHEMA_VERSION = 1

    /** The durable platform scope [accountId + hostId + registrationId + bindingId]. */
    data class Scope(
        val accountId: String,
        val hostId: String,
        val registrationId: String,
        val bindingId: String,
    )

    /** The transient runtime fence layered over a [Scope]. */
    data class Fence(
        val bootId: String,
        val connectionGeneration: Long,
        val taskGeneration: Long,
    )

    /** Allow / drop decision. Drop always carries a stable machine reason string. */
    sealed class Decision {
        object Allow : Decision()
        data class Drop(val reason: String) : Decision()
    }

    const val REASON_NO_ACTIVE_SCOPE = "no-active-scope"
    const val REASON_INVALID = "invalid"
    const val REASON_FUTURE_SCHEMA = "future-schema"
    const val REASON_RETIRED = "retired"
    const val REASON_SCOPE_MISMATCH = "scope-mismatch"
    const val REASON_GENERATION_MISMATCH = "generation-mismatch"
    const val REASON_EXPIRED = "expired"

    private val ACCOUNT_ID = Regex("^acc_[A-Za-z0-9_-]{16,}$")
    private val HOST_ID = Regex("^h_[0-9a-f]{32}$")
    private val REGISTRATION_ID = Regex("^reg_[A-Za-z0-9_-]{16,}$")
    private val BINDING_ID = Regex("^b_[0-9a-f]{32}$")

    /** Matches platform-scope.ts validation exactly; an invalid scope never executes. */
    fun isValidScope(scope: Scope): Boolean =
        ACCOUNT_ID.matches(scope.accountId) &&
            HOST_ID.matches(scope.hostId) &&
            REGISTRATION_ID.matches(scope.registrationId) &&
            BINDING_ID.matches(scope.bindingId)

    fun isValidFence(fence: Fence): Boolean =
        fence.bootId.isNotEmpty() &&
            fence.bootId.length <= 256 &&
            fence.connectionGeneration >= 0 &&
            fence.taskGeneration >= 0

    /**
     * Canonical durable scope key, byte-for-byte identical to the JS
     * `platformScopeKey` (member names sorted, no whitespace, integer schemaVersion).
     * Native retirement markers and JS-supplied scope keys must agree, otherwise a
     * scope retired in one layer would look live in the other.
     */
    fun scopeKey(scope: Scope): String =
        "{\"accountId\":" + quote(scope.accountId) +
            ",\"bindingId\":" + quote(scope.bindingId) +
            ",\"hostId\":" + quote(scope.hostId) +
            ",\"registrationId\":" + quote(scope.registrationId) +
            ",\"schemaVersion\":" + SCHEMA_VERSION + "}"

    /** True only when every durable identifier matches. */
    fun scopeMatches(a: Scope, b: Scope): Boolean =
        a.accountId == b.accountId &&
            a.hostId == b.hostId &&
            a.registrationId == b.registrationId &&
            a.bindingId == b.bindingId

    /** Match only the session capability minted under this exact scope and fence. */
    fun matchesSession(
        scope: Scope,
        fence: Fence,
        sessionId: String,
        candidateScope: Scope?,
        candidateFence: Fence?,
        candidateSessionId: String?,
    ): Boolean = scope == candidateScope && fence == candidateFence && sessionId == candidateSessionId

    /**
     * The single security decision for a click / reply / approve action. Mirrors
     * the JS `mayExecute` order: no-active-scope → invalid → retired → scope-mismatch
     * → generation-mismatch → expired → allow.
     */
    fun mayExecute(
        activeScope: Scope?,
        activeFence: Fence?,
        incomingScope: Scope?,
        incomingFence: Fence?,
        retiredScopeKeys: Set<String>,
        expiresAt: Long?,
        now: Long,
    ): Decision {
        if (activeScope == null || activeFence == null) return Decision.Drop(REASON_NO_ACTIVE_SCOPE)
        if (incomingScope == null || incomingFence == null) return Decision.Drop(REASON_INVALID)
        if (!isValidScope(activeScope) || !isValidScope(incomingScope)) return Decision.Drop(REASON_INVALID)
        if (!isValidFence(incomingFence)) return Decision.Drop(REASON_INVALID)
        if (retiredScopeKeys.contains(scopeKey(incomingScope))) return Decision.Drop(REASON_RETIRED)
        if (!scopeMatches(activeScope, incomingScope)) return Decision.Drop(REASON_SCOPE_MISMATCH)
        if (activeFence.bootId != incomingFence.bootId ||
            activeFence.connectionGeneration != incomingFence.connectionGeneration ||
            activeFence.taskGeneration != incomingFence.taskGeneration
        ) {
            return Decision.Drop(REASON_GENERATION_MISMATCH)
        }
        if (expiresAt != null && expiresAt <= now) return Decision.Drop(REASON_EXPIRED)
        return Decision.Allow
    }

    /** Minimal JSON string quoting. Ids are ASCII-safe, but escape defensively. */
    private fun quote(value: String): String {
        val out = StringBuilder(value.length + 2)
        out.append('"')
        for (c in value) {
            when (c) {
                '"' -> out.append("\\\"")
                '\\' -> out.append("\\\\")
                '\n' -> out.append("\\n")
                '\r' -> out.append("\\r")
                '\t' -> out.append("\\t")
                else -> if (c < ' ') out.append(String.format("\\u%04x", c.code)) else out.append(c)
            }
        }
        out.append('"')
        return out.toString()
    }
}
