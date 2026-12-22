package dev.dshmobile.nativemod

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.util.AtomicFile
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.security.MessageDigest
import java.util.UUID

private typealias Scope = PlatformNotificationActionPolicy.Scope
/** Local logcat tag for platform notification binding diagnostics. */
private const val INBOX_TAG = "CetusInbox"
private typealias Fence = PlatformNotificationActionPolicy.Fence

/** Runtime bindings are installed by the current login. Disk state can only revoke them. */
internal class PlatformNotificationBindings {
    data class Binding(val scope: Scope, val fence: Fence)
    private val active = LinkedHashMap<Scope, Binding>()
    private val latest = LinkedHashMap<Pair<Scope, String>, Fence>()
    private var owner: Binding? = null
    private var loginKey: String? = null
    private var loginManaged = false

    fun setLogin(key: String?): Boolean {
        if (loginManaged && loginKey == key) {
            Log.i(INBOX_TAG, "bindings.setLogin: rejected same login key (keySet=${key != null})")
            return false
        }
        clear()
        // Keep the fence high-water marks across login changes in this process.
        Log.i(INBOX_TAG, "bindings.setLogin: accepted (keySet=${key != null} previousSet=${loginKey != null})")
        loginKey = key
        loginManaged = true
        return true
    }

    fun bind(scope: Scope, fence: Fence, key: String?, authorize: () -> Boolean = { true }): Boolean {
        if (loginManaged && !matchesLogin(key) || !loginManaged && key != null) {
            Log.i(INBOX_TAG, "bindings.bind: reject login mismatch (loginManaged=$loginManaged keyMatch=${matchesLogin(key)})")
            return false
        }
        if (!PlatformNotificationActionPolicy.isValidScope(scope) || !PlatformNotificationActionPolicy.isValidFence(fence)) {
            Log.i(INBOX_TAG, "bindings.bind: reject invalid scope/fence")
            return false
        }
        if (active[scope]?.fence == fence) {
            Log.i(INBOX_TAG, "bindings.bind: already bound with same fence")
            return true
        }
        val fenceKey = scope to fence.bootId
        val previous = latest[fenceKey]
        if (previous != null && !isAfter(fence, previous)) {
            Log.i(INBOX_TAG, "bindings.bind: reject fence not after previous (prevGen=${previous.connectionGeneration} newGen=${fence.connectionGeneration} prevTask=${previous.taskGeneration} newTask=${fence.taskGeneration})")
            return false
        }
        if (latest.size >= MAX_SEEN && fenceKey !in latest) {
            Log.i(INBOX_TAG, "bindings.bind: reject MAX_SEEN")
            return false
        }
        if (loginManaged) {
            val current = owner
            if (current != null && (current.scope.accountId != scope.accountId ||
                        current.scope.registrationId != scope.registrationId || current.fence.bootId != fence.bootId)) {
                Log.i(INBOX_TAG, "bindings.bind: reject owner mismatch (accountSame=${current.scope.accountId == scope.accountId} regSame=${current.scope.registrationId == scope.registrationId} bootSame=${current.fence.bootId == fence.bootId})")
                return false
            }
            if (active.size >= MAX_ACTIVE && scope !in active) {
                Log.i(INBOX_TAG, "bindings.bind: reject MAX_ACTIVE")
                return false
            }
        }
        if (!authorize()) {
            Log.i(INBOX_TAG, "bindings.bind: reject authorize()=false")
            return false
        }
        // Legacy JS can only install one binding at a time.
        if (!loginManaged) active.clear()
        val binding = Binding(scope, fence)
        owner = binding
        active[scope] = binding
        latest.remove(fenceKey)
        latest[fenceKey] = fence
        Log.i(INBOX_TAG, "bindings.bind: success")
        return true
    }

    fun matchesLogin(key: String?): Boolean = key != null && key == loginKey
    // Active login fence for lightweight events-only mode (no DSH computer binding required).
    fun hasActiveLogin(key: String): Boolean = loginManaged && matchesLogin(key)
    // A running service can keep retrying for this verified registration with no live scope.
    fun hasVerifiedLogin(key: String): Boolean = matchesLogin(key) && owner != null
    fun get(scope: Scope?): Binding? = active[scope]
    fun single(): Binding? = active.values.singleOrNull()
    fun clear() {
        active.clear()
        owner = null
    }
    fun latestFence(scope: Scope): Fence? = latest.entries.lastOrNull { it.key.first == scope }?.value

    fun remove(scope: Scope, fence: Fence) {
        if (get(scope)?.fence == fence) active.remove(scope)
    }

    fun retire(scope: Scope) {
        active.remove(scope)
    }

    companion object {
        private const val MAX_ACTIVE = 32
        private const val MAX_SEEN = 1024

        fun isAfter(next: Fence, previous: Fence): Boolean = next.bootId != previous.bootId ||
            next.connectionGeneration > previous.connectionGeneration ||
            next.connectionGeneration == previous.connectionGeneration && next.taskGeneration > previous.taskGeneration

        fun tagPrefix(scope: Scope, fence: Fence? = null): String {
            val scopePrefix = "cetus:platform:${digest(PlatformNotificationActionPolicy.scopeKey(scope))}:"
            return if (fence == null) scopePrefix else
                "$scopePrefix${digest("${fence.connectionGeneration}:${fence.taskGeneration}:${fence.bootId}")}:"
        }

        private fun digest(value: String): String = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}

/** App-private notification metadata. Schema 1 authorities are dropped on upgrade. */
internal class PlatformNotificationInbox private constructor(private val context: Context) {
    companion object {
        const val SCHEMA_VERSION = 2
        private const val FILE_NAME = "platform-notification-inbox-v1.json"
        private const val MAX_RECORDS = 500
        private const val MAX_VISIBLE_AGE_MS = 86_400_000L
        private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

        @Volatile private var instance: PlatformNotificationInbox? = null

        fun get(context: Context): PlatformNotificationInbox = instance ?: synchronized(this) {
            instance ?: PlatformNotificationInbox(context.applicationContext).also { instance = it }
        }

        fun scopeFromJson(obj: JSONObject?): Scope? {
            if (obj == null || (obj.has("schemaVersion") && integer(obj.opt("schemaVersion")) != 1L)) return null
            val scope = Scope(
                obj.opt("accountId") as? String ?: return null,
                obj.opt("hostId") as? String ?: return null,
                obj.opt("registrationId") as? String ?: return null,
                obj.opt("bindingId") as? String ?: return null,
            )
            return scope.takeIf { PlatformNotificationActionPolicy.isValidScope(it) }
        }

        fun fenceFromJson(obj: JSONObject?): Fence? {
            if (obj == null) return null
            val fence = Fence(
                obj.opt("bootId") as? String ?: return null,
                integer(obj.opt("connectionGeneration")) ?: return null,
                integer(obj.opt("taskGeneration")) ?: return null,
            )
            return fence.takeIf { PlatformNotificationActionPolicy.isValidFence(it) }
        }

        private fun integer(value: Any?): Long? {
            val number = value as? Number ?: return null
            val integer = number.toLong()
            return integer.takeIf { it in 0..MAX_SAFE_INTEGER && it.toDouble() == number.toDouble() }
        }

        fun scopeToJson(scope: Scope): JSONObject = JSONObject()
            .put("schemaVersion", PlatformNotificationActionPolicy.SCHEMA_VERSION)
            .put("accountId", scope.accountId).put("hostId", scope.hostId)
            .put("registrationId", scope.registrationId).put("bindingId", scope.bindingId)

        fun fenceToJson(fence: Fence): JSONObject = JSONObject()
            .put("bootId", fence.bootId).put("connectionGeneration", fence.connectionGeneration)
            .put("taskGeneration", fence.taskGeneration)

        fun bootSignature(context: Context): String {
            val count = runCatching {
                Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
            }.getOrDefault(-1)
            if (count >= 0) return "bc:$count"
            return "ep:${(System.currentTimeMillis() - SystemClock.elapsedRealtime()) / 60_000L}"
        }
    }

    enum class ProfileMarker { UNCONFIGURED, CONFIGURED, UNREADABLE, FUTURE }
    data class RetirementOutcome(val scopeKey: String, val completed: Boolean, val failedStep: String?, val retired: Boolean)

    private val file = AtomicFile(File(context.noBackupFilesDir, FILE_NAME))
    private val lock = Any()
    private val bindings = PlatformNotificationBindings()
    private val retiredSessions = HashMap<Scope, MutableSet<String>>()
    private var bindingBoot: String? = null
    private var loginBoot: String? = null
    private var halted = false
    private var marker = ProfileMarker.UNCONFIGURED
    private val state = load()
    val processEpoch: String = UUID.randomUUID().toString()

    private fun load(): JSONObject {
        val parsed = try {
            file.openRead().use { JSONObject(it.bufferedReader().readText()) }
        } catch (_: FileNotFoundException) {
            if (file.baseFile.exists() || File(file.baseFile.path + ".bak").exists() || File(file.baseFile.path + ".new").exists()) {
                marker = ProfileMarker.UNREADABLE
            }
            return JSONObject()
        } catch (_: Exception) {
            marker = ProfileMarker.UNREADABLE
            return JSONObject()
        }
        val version = integer(parsed.opt("schemaVersion"))
        marker = when {
            version != null && version > SCHEMA_VERSION -> ProfileMarker.FUTURE
            version == 1L || version == SCHEMA_VERSION.toLong() -> ProfileMarker.CONFIGURED
            else -> ProfileMarker.UNREADABLE
        }
        if (marker == ProfileMarker.CONFIGURED) {
            for (key in listOf("retired", "retirePending")) {
                if (parsed.has(key) && parsed.optJSONObject(key) == null) marker = ProfileMarker.UNREADABLE
            }
        }
        // No prior-process record or binding is an authorization source. Android visible tags
        // are swept once before any new publication, including tags made by schema 1.
        val retired = parsed.optJSONObject("retired") ?: JSONObject()
        val pending = parsed.optJSONObject("retirePending") ?: JSONObject()
        for (key in pending.keys().asSequence()) {
            if (!retired.has(key)) retired.put(key, pending.get(key))
        }
        return JSONObject().put("retired", retired).put("retirePending", pending)
    }

    private fun writable() = marker != ProfileMarker.UNREADABLE && marker != ProfileMarker.FUTURE

    private fun persist(): Boolean {
        if (!writable()) return false
        state.put("schemaVersion", SCHEMA_VERSION)
        val output = runCatching { file.startWrite() }.getOrElse { return false }
        return try {
            output.write(state.toString().toByteArray(Charsets.UTF_8))
            file.finishWrite(output)
            true
        } catch (_: Exception) {
            file.failWrite(output)
            false
        }
    }

    private fun persistCritical(): Boolean = persist().also { halted = !it }

    private fun bucket(key: String): JSONObject = state.optJSONObject(key) ?: JSONObject().also { state.put(key, it) }
    private fun retired() = bucket("retired")
    private fun pending() = bucket("retirePending")
    private fun records() = bucket("records")
    private fun scopeKey(scope: Scope) = PlatformNotificationActionPolicy.scopeKey(scope)

    fun markConfigured(): Boolean = synchronized(lock) {
        if (!writable() || halted) return false
        if (!persistCritical()) return false
        marker = ProfileMarker.CONFIGURED
        true
    }

    fun profileMarker(): ProfileMarker = synchronized(lock) {
        if (halted && writable()) ProfileMarker.UNREADABLE else marker
    }

    fun currentBootSignature(): String = bootSignature(context)

    private fun live(binding: PlatformNotificationBindings.Binding?): PlatformNotificationBindings.Binding? =
        binding?.takeIf { !halted && marker == ProfileMarker.CONFIGURED &&
            !retired().has(scopeKey(it.scope)) && bindingBoot == currentBootSignature() }

    fun activeBinding(scope: Scope?): PlatformNotificationBindings.Binding? = synchronized(lock) { live(bindings.get(scope)) }
    fun activeScope(): Scope? = synchronized(lock) { live(bindings.single())?.scope }

    fun isBackgroundLoginKey(key: String): Boolean = synchronized(lock) {
        writable() && !halted && bindings.matchesLogin(key)
    }

    fun isCurrentBackgroundLogin(key: String): Boolean = synchronized(lock) {
        !halted && marker == ProfileMarker.CONFIGURED && bindingBoot == currentBootSignature() && bindings.hasVerifiedLogin(key)
    }

    fun isVerifiedEventsLogin(key: String): Boolean = synchronized(lock) {
        !halted && marker == ProfileMarker.CONFIGURED && loginBoot == currentBootSignature() && bindings.hasActiveLogin(key)
    }

    fun setLogin(key: String?): Boolean = synchronized(lock) {
        val accepted = bindings.setLogin(key)
        Log.i(INBOX_TAG, "inbox.setLogin: keySet=${key != null} accepted=$accepted halted=$halted")
        if (!accepted) return false
        retiredSessions.clear()
        bindingBoot = null
        loginBoot = if (key != null) currentBootSignature() else null
        state.remove("records")
        true
    }

    fun clearActiveScopes() = synchronized(lock) {
        bindings.clear()
        retiredSessions.clear()
        bindingBoot = null
        loginBoot = null
        state.remove("records")
    }

    fun bind(scope: Scope, fence: Fence, loginKey: String?, freshProof: Boolean = false): Boolean = synchronized(lock) {
        val key = scopeKey(scope)
        if (!writable() || halted) {
            Log.i(INBOX_TAG, "inbox.bind: reject unwritable/halted (halted=$halted)")
            return false
        }
        val retirement = retired().opt(key)
        if (retirement != null) {
            if (!freshProof || loginKey == null || pending().has(key) || retirement !is JSONObject) {
                Log.i(INBOX_TAG, "inbox.bind: reject retirement gate (freshProof=$freshProof loginKeySet=${loginKey != null})")
                return false
            }
            if (scopeFromJson(retirement.optJSONObject("scope")) != scope) {
                Log.i(INBOX_TAG, "inbox.bind: reject retired scope mismatch")
                return false
            }
            if (retirement.has("fence")) {
                val retiredFence = fenceFromJson(retirement.optJSONObject("fence")) ?: return false
                if (!PlatformNotificationBindings.isAfter(fence, retiredFence)) {
                    Log.i(INBOX_TAG, "inbox.bind: reject fence not after retired fence")
                    return false
                }
            }
        }
        val previousSingle = bindings.single()
        val previous = bindings.get(scope)
        if (marker != ProfileMarker.CONFIGURED && !markConfigured()) {
            Log.i(INBOX_TAG, "inbox.bind: reject profile marker (marker=$marker)")
            return false
        }
        if (!bindings.bind(scope, fence, loginKey) {
                if (retirement == null) true else {
                    retired().remove(key)
                    persistCritical().also { if (!it) retired().put(key, retirement) }
                }
            }) {
            Log.i(INBOX_TAG, "inbox.bind: bindings.bind returned false")
            return false
        }
        bindingBoot = currentBootSignature()
        if (previous?.fence != fence) {
            retiredSessions.remove(scope)
            records().remove(key)
        }
        if (previousSingle != null && previousSingle.scope != scope && bindings.get(previousSingle.scope) == null) {
            retiredSessions.remove(previousSingle.scope)
            records().remove(scopeKey(previousSingle.scope))
        }
        Log.i(INBOX_TAG, "inbox.bind: success")
        true
    }

    fun clearBinding(scope: Scope, fence: Fence) = synchronized(lock) {
        if (bindings.get(scope)?.fence == fence) {
            bindings.remove(scope, fence)
            retiredSessions.remove(scope)
            records().remove(scopeKey(scope))
        }
    }

    fun retiredScopeKeys(): Set<String> = synchronized(lock) { retired().keys().asSequence().toSet() }

    fun isSessionRetired(scope: Scope, fence: Fence, sessionId: String?): Boolean = synchronized(lock) {
        sessionId != null && bindings.get(scope)?.fence == fence && retiredSessions[scope]?.contains(sessionId) == true
    }

    fun markSessionRetired(scope: Scope, fence: Fence, sessionId: String) = synchronized(lock) {
        if (bindings.get(scope)?.fence == fence) retiredSessions.getOrPut(scope) { HashSet() }.add(sessionId)
    }

    fun record(scope: Scope, fence: Fence, recordId: String, kind: String, actionIds: List<String>,
               createdAt: Long, expiresAt: Long?, sessionId: String? = null): Boolean = synchronized(lock) {
        val now = System.currentTimeMillis()
        require(recordId.isNotBlank() && recordId.length <= 256 && kind.isNotBlank() && kind.length <= 64)
        require(actionIds.size <= 4 && actionIds.all { it.isNotBlank() && it.length <= 128 })
        require(sessionId == null || sessionId.length in 1..256)
        val expiry = minOf(expiresAt ?: Long.MAX_VALUE, now + MAX_VISIBLE_AGE_MS)
        if (expiry <= now || activeBinding(scope)?.fence != fence || isSessionRetired(scope, fence, sessionId)) return false
        val key = scopeKey(scope)
        val previous = records().optJSONArray(key) ?: JSONArray()
        val next = JSONArray()
        for (i in maxOf(0, previous.length() - MAX_RECORDS + 1) until previous.length()) {
            val entry = previous.optJSONObject(i) ?: continue
            if (entry.optString("recordId") != recordId && entry.optLong("expiresAt") > now) next.put(entry)
        }
        val entry = JSONObject().put("recordId", recordId).put("scopeKey", key).put("kind", kind)
            .put("actionIds", JSONArray(actionIds)).put("createdAt", createdAt).put("expiresAt", expiry)
            .put("scope", scopeToJson(scope)).put("fence", fenceToJson(fence))
        if (sessionId != null) entry.put("sessionId", sessionId)
        records().put(key, next.put(entry))
        if (persist()) return true
        records().put(key, previous)
        false
    }

    fun inbox(scope: Scope): List<Map<String, Any?>> = synchronized(lock) {
        val fence = activeBinding(scope)?.fence ?: return emptyList()
        val now = System.currentTimeMillis()
        entries(scope).filter { it.optLong("expiresAt") > now &&
            !isSessionRetired(scope, fence, it.optString("sessionId")) }.map(::recordToMap).toList()
    }

    private fun entries(scope: Scope): Sequence<JSONObject> {
        val rows = records().optJSONArray(scopeKey(scope)) ?: return emptySequence()
        return (0 until rows.length()).asSequence().mapNotNull(rows::optJSONObject)
    }

    fun sessionRecordIds(scope: Scope, fence: Fence, sessionId: String): List<String> = synchronized(lock) {
        entries(scope).filter { fenceFromJson(it.optJSONObject("fence")) == fence && it.optString("sessionId") == sessionId }
            .map { it.getString("recordId") }.toList()
    }

    fun clearRecord(scope: Scope, fence: Fence, id: String) = synchronized(lock) {
        val key = scopeKey(scope)
        if (records().has(key)) {
            val remaining = entries(scope).filterNot { it.optString("recordId") == id && fenceFromJson(it.optJSONObject("fence")) == fence }
            records().put(key, JSONArray(remaining.toList()))
        }
    }

    fun clearRecords(scope: Scope): Boolean = synchronized(lock) {
        records().remove(scopeKey(scope))
        persist()
    }

    fun persistCleanup(): Boolean = synchronized(lock) {
        if (marker == ProfileMarker.UNCONFIGURED) true else !halted && persist()
    }

    private fun markRetired(scope: Scope, categories: List<String>): Boolean {
        if (!writable()) return false
        val key = scopeKey(scope)
        val entry = JSONObject().put("scope", scopeToJson(scope)).put("retiredAt", System.currentTimeMillis())
            .put("categories", JSONArray(categories))
        val latestFence = bindings.latestFence(scope)
        val priorFence = retired().optJSONObject(key)?.optJSONObject("fence")
        if (latestFence != null) entry.put("fence", fenceToJson(latestFence))
        else if (priorFence != null) entry.put("fence", priorFence)
        bindings.retire(scope)
        retiredSessions.remove(scope)
        retired().put(key, entry)
        pending().put(key, entry)
        return persistCritical().also { if (it) marker = ProfileMarker.CONFIGURED }
    }

    fun retire(scope: Scope, categories: List<String>, cancelVisible: (Scope) -> Unit): RetirementOutcome = synchronized(lock) {
        val key = scopeKey(scope)
        if (!markRetired(scope, categories)) return RetirementOutcome(key, false, "mark-retired-durable", false)
        finishRetirement(scope, cancelVisible)
    }

    private fun finishRetirement(scope: Scope, cancelVisible: (Scope) -> Unit): RetirementOutcome {
        val key = scopeKey(scope)
        if (runCatching { cancelVisible(scope) }.isFailure) return RetirementOutcome(key, false, "cancel-visible", true)
        records().remove(key)
        val entry = pending().remove(key)
        if (!persist()) {
            pending().put(key, entry)
            return RetirementOutcome(key, false, "clear-records", true)
        }
        return RetirementOutcome(key, true, null, true)
    }

    fun recoverPendingRetirements(cancelVisible: (Scope) -> Unit) = synchronized(lock) {
        if (halted || !writable()) return@synchronized
        for (key in pending().keys().asSequence().toList()) {
            val scope = scopeFromJson(pending().optJSONObject(key)?.optJSONObject("scope")) ?: continue
            if (scopeKey(scope) == key) finishRetirement(scope, cancelVisible)
        }
    }

    private fun recordToMap(entry: JSONObject): Map<String, Any?> {
        val actions = entry.getJSONArray("actionIds")
        val fence = entry.getJSONObject("fence")
        val scope = entry.getJSONObject("scope")
        return buildMap {
            put("recordId", entry.getString("recordId"))
            put("scopeKey", entry.getString("scopeKey"))
            put("kind", entry.getString("kind"))
            put("createdAt", entry.getLong("createdAt"))
            put("expiresAt", entry.getLong("expiresAt"))
            put("actionIds", (0 until actions.length()).map(actions::getString))
            put("scope", listOf("accountId", "hostId", "registrationId", "bindingId").associateWith(scope::getString))
            put("fence", mapOf("bootId" to fence.getString("bootId"), "connectionGeneration" to fence.getLong("connectionGeneration"),
                "taskGeneration" to fence.getLong("taskGeneration")))
            if (entry.has("sessionId")) put("sessionId", entry.getString("sessionId"))
        }
    }
}
