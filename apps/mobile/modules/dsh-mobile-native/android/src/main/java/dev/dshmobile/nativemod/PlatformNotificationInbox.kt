package dev.dshmobile.nativemod

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Phase C — item 19: durable, platform-scoped native notification records, a
 * persistent inbox, action retirement and the durable active-scope binding
 * (main design §9, §19 / scenario §525).
 *
 * Why a separate store from [CetusNotifications]? That store keys capabilities by
 * an opaque token and has no notion of the durable platform scope, so it cannot on
 * its own prove "this scope is revoked" after a crash. This store is keyed by the
 * canonical platform scope key and keeps:
 *  - a DURABLE retired marker per scope, and
 *  - a DURABLE active-scope + runtime-fence binding that headless / cold-start code
 *    can read before the JS runtime has started.
 *
 * The retired marker is written FIRST on retirement, so even if the process dies
 * before the visible notifications are cancelled or the records cleared, the next
 * cold start loads the marker and refuses to act on the scope (fail closed).
 *
 * Records survive process death and reboot because they live in an [AtomicFile]
 * under `noBackupFilesDir` (never backed up, never read by another install).
 *
 * Legacy compatibility: nothing here is mandatory. [CetusNotifications] only consults
 * this store when an active scope has been bound; an unconfigured install keeps its
 * legacy token-only behaviour.
 */
internal class PlatformNotificationInbox private constructor(private val context: Context) {
    companion object {
        const val SCHEMA_VERSION = 1
        private const val FILE_NAME = "platform-notification-inbox-v1.json"

        @Volatile
        private var instance: PlatformNotificationInbox? = null

        fun get(context: Context): PlatformNotificationInbox {
            val app = context.applicationContext
            return instance ?: synchronized(this) {
                instance ?: PlatformNotificationInbox(app).also { instance = it }
            }
        }

        /** Parse a [PlatformNotificationActionPolicy.Scope] from persisted/intent JSON. */
        fun scopeFromJson(obj: JSONObject?): PlatformNotificationActionPolicy.Scope? {
            if (obj == null) return null
            val accountId = obj.optString("accountId", "")
            val hostId = obj.optString("hostId", "")
            val registrationId = obj.optString("registrationId", "")
            val bindingId = obj.optString("bindingId", "")
            if (accountId.isEmpty() || hostId.isEmpty() || registrationId.isEmpty() || bindingId.isEmpty()) return null
            return PlatformNotificationActionPolicy.Scope(accountId, hostId, registrationId, bindingId)
        }

        /** Parse a [PlatformNotificationActionPolicy.Fence] from persisted/intent JSON. */
        fun fenceFromJson(obj: JSONObject?): PlatformNotificationActionPolicy.Fence? {
            if (obj == null) return null
            val bootId = obj.optString("bootId", "")
            if (bootId.isEmpty()) return null
            val connectionGeneration = obj.optLong("connectionGeneration", -1L)
            val taskGeneration = obj.optLong("taskGeneration", -1L)
            if (connectionGeneration < 0 || taskGeneration < 0) return null
            return PlatformNotificationActionPolicy.Fence(bootId, connectionGeneration, taskGeneration)
        }

        fun scopeToJson(scope: PlatformNotificationActionPolicy.Scope): JSONObject = JSONObject()
            .put("schemaVersion", PlatformNotificationActionPolicy.SCHEMA_VERSION)
            .put("accountId", scope.accountId)
            .put("hostId", scope.hostId)
            .put("registrationId", scope.registrationId)
            .put("bindingId", scope.bindingId)

        fun fenceToJson(fence: PlatformNotificationActionPolicy.Fence): JSONObject = JSONObject()
            .put("bootId", fence.bootId)
            .put("connectionGeneration", fence.connectionGeneration)
            .put("taskGeneration", fence.taskGeneration)

        /**
         * Device-derived signature of the CURRENT boot. Deliberately NOT taken from any
         * intent extra: a stale task cannot claim the current boot. Stable within one boot
         * (boot count + coalesced boot epoch) and changes across reboot.
         */
        fun bootSignature(context: Context): String {
            val count = runCatching {
                Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
            }.getOrDefault(-1)
            val epochBucket = runCatching {
                (System.currentTimeMillis() - SystemClock.elapsedRealtime()) / 60_000L
            }.getOrDefault(-1L)
            return "bc:$count:ep:$epochBucket"
        }
    }

    /**
     * Durable marker describing whether this install has EVER been platform-configured.
     * Read before trusting the LACK of platform scope extras on a headless/cold-start
     * intent: an install that was configured once keeps this marker across logout, so a
     * late stale task with no extras is fenced instead of falling back to legacy launch.
     */
    enum class ProfileMarker { UNCONFIGURED, CONFIGURED, UNREADABLE, FUTURE }

    private val file = AtomicFile(File(context.noBackupFilesDir, FILE_NAME))
    private val lock = Any()
    private var existed = false
    private var unreadable = false
    private var futureSchema = false
    private var state: JSONObject = load()

    /**
     * Volatile in-memory halt. Set when a SECURITY-CRITICAL durable write fails (active-scope
     * bind, retire marker, configure marker). While halted every gate treats the durable state
     * as untrusted ([ProfileMarker.UNREADABLE]) so connection / credential reads / business are
     * blocked even though the on-disk file could not be updated. A restart re-reads the durable
     * state; a pending retirement marker lets it complete the retirement before resuming.
     */
    @Volatile
    private var halted = false

    /** Outcome of an ordered retirement. Mirrors the JS RetirementResult shape. */
    data class RetirementOutcome(
        val scopeKey: String,
        val completed: Boolean,
        val failedStep: String?,
        val retired: Boolean,
    )

    private fun load(): JSONObject {
        existed = runCatching { file.baseFile.exists() }.getOrDefault(false)
        val parsed = runCatching { file.openRead().use { JSONObject(it.bufferedReader().readText()) } }.getOrNull()
        if (parsed == null) {
            if (existed) unreadable = true
            return JSONObject()
        }
        futureSchema = parsed.optInt("schemaVersion", 0) > SCHEMA_VERSION
        return parsed
    }

    private fun persist(): Boolean = synchronized(lock) {
        if (unreadable || futureSchema) return false
        state.put("schemaVersion", SCHEMA_VERSION)
        val output = runCatching { file.startWrite() }.getOrElse { return false }
        return try {
            output.write(state.toString().toByteArray(Charsets.UTF_8))
            output.flush()
            file.finishWrite(output)
            true
        } catch (cause: Throwable) {
            file.failWrite(output)
            false
        }
    }

    /**
     * Persist a SECURITY-CRITICAL transition. A failed write halts the store so the caller can
     * never treat a non-durable retirement/bind as success: business stays blocked until a later
     * successful write (or a restart that re-reads durable state) resolves it.
     */
    private fun persistOrHalt(): Boolean {
        val ok = persist()
        if (!ok) halted = true
        return ok
    }

    private fun retiredObject(): JSONObject = state.optJSONObject("retired") ?: JSONObject().also { state.put("retired", it) }
    private fun recordsObject(): JSONObject = state.optJSONObject("records") ?: JSONObject().also { state.put("records", it) }
    private fun retirePendingObject(): JSONObject = state.optJSONObject("retirePending") ?: JSONObject().also { state.put("retirePending", it) }
    private fun retiredSessions(): JSONObject = state.optJSONObject("retiredSessions") ?: JSONObject().also { state.put("retiredSessions", it) }
    private fun sessionCleanup(): JSONObject = state.optJSONObject("sessionCleanup") ?: JSONObject().also { state.put("sessionCleanup", it) }

    private fun bindingMatches(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean =
        scopeFromJson(state.optJSONObject("activeScope")) == scope && fenceFromJson(state.optJSONObject("activeFence")) == fence

    fun isSessionRetired(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence, sessionId: String?): Boolean =
        synchronized(lock) { sessionId != null && bindingMatches(scope, fence) && retiredSessions().has(sessionId) }

    /** Secure retirement first. Keep visible ids for crash recovery until native cancellation completes. */
    fun markSessionRetired(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence, sessionId: String, visibleIds: Set<String>): Boolean = synchronized(lock) {
        if (!bindingMatches(scope, fence)) return true  // Superseded generations are already fenced.
        retiredSessions().put(sessionId, true)
        for (id in visibleIds) sessionCleanup().put(id, true)
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        val records = recordsObject().optJSONArray(key) ?: JSONArray()
        val kept = JSONArray()
        for (i in 0 until records.length()) {
            val entry = records.optJSONObject(i) ?: continue
            if (entry.optString("sessionId") == sessionId) {
                sessionCleanup().put(entry.getString("recordId"), true)
            } else kept.put(entry)
        }
        recordsObject().put(key, kept)
        persistOrHalt()
    }

    fun recoverSessionCleanup(cancel: (String) -> Unit) = synchronized(lock) {
        val cleanup = sessionCleanup()
        val ids = cleanup.keys().asSequence().toList()
        for (id in ids) {
            if (runCatching { cancel(id) }.isSuccess) cleanup.remove(id)
        }
        if (ids.isNotEmpty()) persist()
    }

    fun clearBinding(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean = synchronized(lock) {
        if (!bindingMatches(scope, fence)) return true
        clearActiveScope()
    }

    // ---- durable active scope binding (survives process death for headless). ----

    /**
     * Persist the currently-active platform scope + runtime fence. Called once the
     * account/lease is published. Durable so a cold start can fence against it.
     */
    private var boundInThisProcess = false

    fun setActiveScope(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean =
        synchronized(lock) {
            if (halted || retiredObject().has(PlatformNotificationActionPolicy.scopeKey(scope))) return false
            if (!bindingMatches(scope, fence)) state.remove("retiredSessions")
            state.put("activeScope", scopeToJson(scope))
            state.put("activeFence", fenceToJson(fence))
            state.put("platformConfigured", true)
            state.put("activeBootSignature", bootSignature(context))
            persistOrHalt().also { boundInThisProcess = it }
        }

    /** Clear the active scope binding, e.g. after a completed logout/switch. */
    fun clearActiveScope(): Boolean = synchronized(lock) {
        boundInThisProcess = false
        state.remove("activeScope")
        state.remove("activeFence")
        state.remove("activeBootSignature")
        persistOrHalt()
    }

    /**
     * Durably record that this install has been configured for the platform, WITHOUT publishing an
     * active scope binding. Written at configured startup so untagged headless entrypoints after a
     * cold start observe CONFIGURED and fence, rather than falling back to legacy.
     */
    fun markConfigured(): Boolean = synchronized(lock) {
        state.put("platformConfigured", true)
        persistOrHalt()
    }

    /**
     * Classify this install's durable platform state so headless code can fail closed.
     * A file that exists but cannot be parsed, or whose schema is newer than we know, is
     * treated as configured-but-untrusted (fence), never as legacy. An in-memory halt from
     * a failed security-critical write, or an outstanding durable retire-pending marker,
     * also reads as untrusted so business stays blocked until the retirement completes.
     */
    fun profileMarker(): ProfileMarker = synchronized(lock) {
        if (halted) return ProfileMarker.UNREADABLE
        if (!existed && !state.has("platformConfigured")) return ProfileMarker.UNCONFIGURED
        if (unreadable) return ProfileMarker.UNREADABLE
        if (futureSchema) return ProfileMarker.FUTURE
        if (retirePendingObject().length() > 0) return ProfileMarker.UNREADABLE
        ProfileMarker.CONFIGURED
    }

    /**
     * True only when a durable active binding exists AND it was written on the CURRENT
     * device boot. This detects "persisted scope from a previous boot" so a task minted
     * before a reboot cannot be treated as the live scope.
     */
    fun isActiveBindingFresh(): Boolean = synchronized(lock) {
        if (!boundInThisProcess || halted) return false
        if (state.optJSONObject("activeScope") == null || state.optJSONObject("activeFence") == null) return false
        state.optString("activeBootSignature", "") == bootSignature(context)
    }

    /**
     * The device-derived signature of the CURRENT boot, for callers that must compare a
     * queued action/token against the real boot even when no active scope is bound.
     */
    fun currentBootSignature(): String = bootSignature(context)

    fun activeScope(): PlatformNotificationActionPolicy.Scope? = synchronized(lock) {
        scopeFromJson(state.optJSONObject("activeScope"))
    }

    fun activeFence(): PlatformNotificationActionPolicy.Fence? = synchronized(lock) {
        fenceFromJson(state.optJSONObject("activeFence"))
    }

    /** Scope keys durably marked retired. Load this before consuming any inbox. */
    fun retiredScopeKeys(): Set<String> = synchronized(lock) {
        val keys = retiredObject().keys()
        val out = LinkedHashSet<String>()
        while (keys.hasNext()) out.add(keys.next())
        out
    }

    fun isRetired(scopeKey: String): Boolean = synchronized(lock) { retiredObject().has(scopeKey) }

    /**
     * The single security decision for a queued action, combining the durable
     * retired markers with [PlatformNotificationActionPolicy]. The native broadcast
     * receiver / headless entry point must call this before executing anything.
     */
    fun mayExecute(
        activeScope: PlatformNotificationActionPolicy.Scope?,
        activeFence: PlatformNotificationActionPolicy.Fence?,
        incomingScope: PlatformNotificationActionPolicy.Scope?,
        incomingFence: PlatformNotificationActionPolicy.Fence?,
        expiresAt: Long?,
        now: Long,
    ): PlatformNotificationActionPolicy.Decision = PlatformNotificationActionPolicy.mayExecute(
        activeScope = activeScope,
        activeFence = activeFence,
        incomingScope = incomingScope,
        incomingFence = incomingFence,
        retiredScopeKeys = retiredScopeKeys(),
        expiresAt = expiresAt,
        now = now,
    )

    /**
     * Durably mark a scope retired and persist it. This is the FIRST retirement
     * step and the only one whose success is load-bearing: once it returns true the
     * scope can never execute an action again, even after a crash.
     *
     * It ALSO records a durable `retirePending` marker in the SAME atomic write. If the
     * process dies before the visible notifications are cancelled / records cleared, the
     * next start sees the pending marker and [recoverPendingRetirements] finishes the job —
     * so a restart can recover and complete retirement, and "the notification disappeared"
     * or "JS cleared its store" is never treated as proof of revocation.
     */
    fun markRetired(scope: PlatformNotificationActionPolicy.Scope, categories: List<String>): Boolean =
        synchronized(lock) {
            val key = PlatformNotificationActionPolicy.scopeKey(scope)
            val entry = JSONObject()
                .put("scopeKey", key)
                .put("retiredAt", System.currentTimeMillis())
                .put("categories", JSONArray(categories))
                .put("scope", scopeToJson(scope))
            retiredObject().put(key, entry)
            retirePendingObject().put(key, entry)
            persistOrHalt()
        }

    /** Scope keys with a durable retirement that has not been fully completed yet. */
    fun pendingRetirementKeys(): Set<String> = synchronized(lock) {
        val keys = retirePendingObject().keys()
        val out = LinkedHashSet<String>()
        while (keys.hasNext()) out.add(keys.next())
        out
    }

    /**
     * Recover and COMPLETE any retirement that a crash left pending: for each pending key,
     * cancel its still-visible notifications (via [cancelVisible]), clear its records and
     * active binding, then drop the pending marker. Idempotent; safe to call at every startup.
     * Returns the number of retirements completed.
     */
    fun recoverPendingRetirements(cancelVisible: (List<String>) -> Unit): Int {
        var completed = 0
        for (key in pendingRetirementKeys()) {
            val entry = synchronized(lock) { retirePendingObject().optJSONObject(key) } ?: continue
            val scope = scopeFromJson(entry.optJSONObject("scope")) ?: continue
            runCatching { cancelVisible(recordIds(scope)) }
            runCatching { clearActiveScopeIfMatches(scope) }
            runCatching { clearRecords(scope) }
            synchronized(lock) {
                retirePendingObject().remove(key)
                persist()
            }
            completed++
        }
        return completed
    }

    /**
     * Persist a native notification record under its platform scope. Refused if
     * the scope is already retired, so a late event for a logged-out account can
     * never repopulate the inbox. Returns true only when durably written.
     */
    fun record(
        scope: PlatformNotificationActionPolicy.Scope,
        fence: PlatformNotificationActionPolicy.Fence,
        recordId: String,
        kind: String,
        actionIds: List<String>,
        createdAt: Long,
        expiresAt: Long?,
        sessionId: String? = null,
    ): Boolean = synchronized(lock) {
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        if (halted || !bindingMatches(scope, fence) || retiredObject().has(key) || isSessionRetired(scope, fence, sessionId)) return false
        val previous = recordsObject().optJSONArray(key) ?: JSONArray()
        val records = JSONArray()
        for (i in maxOf(0, previous.length() - 499) until previous.length()) {
            val old = previous.optJSONObject(i) ?: continue
            if (old.optString("recordId") == recordId || old.optLong("expiresAt", Long.MAX_VALUE) <= createdAt) continue
            records.put(old)
        }
        recordsObject().put(key, records)
        val entry = JSONObject()
            .put("recordId", recordId)
            .put("scopeKey", key)
            .put("kind", kind)
            .put("createdAt", createdAt)
            .put("actionIds", JSONArray(actionIds))
            .put("scope", scopeToJson(scope))
            .put("fence", fenceToJson(fence))
        if (expiresAt != null) entry.put("expiresAt", expiresAt)
        if (sessionId != null) entry.put("sessionId", sessionId)
        records.put(entry)
        persist()
    }

    /** Records currently in the durable inbox for a scope (empty when retired). */
    fun inbox(scope: PlatformNotificationActionPolicy.Scope): List<Map<String, Any?>> = synchronized(lock) {
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        val fence = activeFence() ?: return emptyList()
        if (!isActiveBindingFresh() || !bindingMatches(scope, fence) || retiredObject().has(key)) return emptyList()
        val records = recordsObject().optJSONArray(key) ?: return emptyList()
        val out = ArrayList<Map<String, Any?>>(records.length())
        val now = System.currentTimeMillis()
        for (i in 0 until records.length()) {
            val entry = records.optJSONObject(i) ?: continue
            if (fenceFromJson(entry.optJSONObject("fence")) != fence || entry.optLong("expiresAt", Long.MAX_VALUE) <= now) continue
            if (retiredSessions().has(entry.optString("sessionId"))) continue
            out.add(recordToMap(entry))
        }
        out
    }

    /** Record ids (app notification ids) for a scope, used to cancel visible notifications. */
    fun recordIds(scope: PlatformNotificationActionPolicy.Scope): List<String> = synchronized(lock) {
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        val records = recordsObject().optJSONArray(key) ?: return emptyList()
        val out = ArrayList<String>(records.length())
        for (i in 0 until records.length()) {
            val entry = records.optJSONObject(i) ?: continue
            val id = entry.optString("recordId", "")
            if (id.isNotEmpty()) out.add(id)
        }
        out
    }

    /** Remove persisted records for a scope (does NOT cancel visible notifications). */
    fun clearRecords(scope: PlatformNotificationActionPolicy.Scope): Boolean = synchronized(lock) {
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        recordsObject().remove(key)
        persist()
    }

    /**
     * Ordered retirement for one scope: durably mark retired, THEN cancel the
     * visible notifications, THEN clear the records. Cancelling visible
     * notifications alone is not proof of revocation, so the durable marker runs
     * first and a failure at a later step still leaves the scope retired.
     *
     * [cancelVisible] receives the record ids for the scope; the caller owns the
     * notification identity/tag scheme.
     */
    fun retire(
        scope: PlatformNotificationActionPolicy.Scope,
        categories: List<String>,
        cancelVisible: (List<String>) -> Unit,
    ): RetirementOutcome {
        val key = PlatformNotificationActionPolicy.scopeKey(scope)
        if (!markRetired(scope, categories)) {
            return RetirementOutcome(key, completed = false, failedStep = "mark-retired-durable", retired = false)
        }
        try {
            cancelVisible(recordIds(scope))
        } catch (cause: Throwable) {
            return RetirementOutcome(key, completed = false, failedStep = "cancel-visible", retired = true)
        }
        val cleared = runCatching { clearActiveScopeIfMatches(scope) && clearRecords(scope) }.getOrDefault(false)
        if (!cleared) return RetirementOutcome(key, completed = false, failedStep = "clear-records", retired = true)
        // Every step finished: drop the durable pending marker so a later start does not retry.
        synchronized(lock) { retirePendingObject().remove(key); persist() }
        return RetirementOutcome(key, completed = true, failedStep = null, retired = true)
    }

    /** After retirement, drop the active binding if it is the retired scope. */
    private fun clearActiveScopeIfMatches(scope: PlatformNotificationActionPolicy.Scope) = synchronized(lock) {
        val active = scopeFromJson(state.optJSONObject("activeScope"))
        if (active != null && PlatformNotificationActionPolicy.scopeMatches(active, scope)) {
            state.remove("activeScope")
            state.remove("activeFence")
            state.remove("activeBootSignature")
            return@synchronized persist()
        }
        true
    }

    private fun recordToMap(entry: JSONObject): Map<String, Any?> {
        val actionIds = ArrayList<String>()
        entry.optJSONArray("actionIds")?.let { arr -> for (i in 0 until arr.length()) actionIds.add(arr.optString(i)) }
        val scopeObj = entry.optJSONObject("scope")
        val fenceObj = entry.optJSONObject("fence")
        val map = LinkedHashMap<String, Any?>()
        map["recordId"] = entry.optString("recordId")
        map["scopeKey"] = entry.optString("scopeKey")
        map["kind"] = entry.optString("kind")
        map["createdAt"] = entry.optLong("createdAt")
        map["actionIds"] = actionIds
        if (scopeObj != null) map["scope"] = scopeToMap(scopeObj)
        if (fenceObj != null) {
            val fenceMap = LinkedHashMap<String, Any?>()
            fenceMap["bootId"] = fenceObj.optString("bootId")
            fenceMap["connectionGeneration"] = fenceObj.optLong("connectionGeneration")
            fenceMap["taskGeneration"] = fenceObj.optLong("taskGeneration")
            map["fence"] = fenceMap
        }
        if (entry.has("sessionId")) map["sessionId"] = entry.optString("sessionId")
        if (entry.has("expiresAt")) map["expiresAt"] = entry.optLong("expiresAt")
        return map
    }

    private fun scopeToMap(obj: JSONObject): Map<String, Any?> = mapOf(
        "accountId" to obj.optString("accountId"),
        "hostId" to obj.optString("hostId"),
        "registrationId" to obj.optString("registrationId"),
        "bindingId" to obj.optString("bindingId"),
    )
}
