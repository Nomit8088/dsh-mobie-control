package dev.dshmobile.nativemod

import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong

internal data class SwitchIntent(val from: String?, val to: String?, val revision: Long, val phase: String)

internal data class ActiveAccess(val activeId: String?, val revision: Long, val intent: SwitchIntent?) {
  fun permitsManaged() = intent == null && activeId == "managed"
  fun permitsPersonal(profile: String, pairing: Boolean) = intent == null && if (pairing) activeId == null else activeId == profile

  fun requireNext(previous: ActiveAccess?, retired: SwitchIntent?) {
    if (previous == null && this == ActiveAccess("managed", 1, null)) return
    val old = previous ?: ActiveAccess(null, 0, null)
    val pending = old.intent
    if (pending == null) {
      check(intent?.phase == "freezing" && intent.from == old.activeId && intent.revision == old.revision &&
        activeId == old.activeId && revision == old.revision && intent.to != old.activeId)
      return
    }
    check(retired?.copy(phase = pending.phase) == pending)
    val expected = when (pending.phase) {
      "freezing" -> old.copy(intent = pending.copy(phase = "retired"))
      "retired" -> ActiveAccess(pending.to, pending.revision + 1, pending.copy(phase = "activated"))
      "activated" -> old.copy(intent = null)
      else -> error("invalid phase")
    }
    check(this == expected)
  }

  companion object {
    const val KEY = "cetus.active.v1"
    private val profile = Regex("(?:workbench|bot):[0-9a-f]{32}")
    fun parse(raw: String): ActiveAccess {
      fun id(value: Any): String? {
        if (value === JSONObject.NULL) return null
        require(value is String && (value == "managed" || profile.matches(value)))
        return value
      }
      fun counter(value: Any): Long {
        require(value is Int || value is Long)
        return (value as Number).toLong().also { require(it in 0..9_007_199_254_740_991L) }
      }
      require(raw.length in 1..1024)
      val data = JSONObject(raw)
      require(data.length() == 4 && data.get("schema") == 1)
      val active = id(data.get("activeId"))
      val revision = counter(data.get("revision"))
      require(revision > 0 || active == null)
      if (data.get("intent") === JSONObject.NULL) return ActiveAccess(active, revision, null)
      val obj = data.getJSONObject("intent")
      require(obj.length() == 4)
      val intent = SwitchIntent(id(obj.get("fromId")), id(obj.get("toId")), counter(obj.get("expectedRevision")), obj.get("phase") as String)
      require(intent.from != intent.to && intent.revision < 9_007_199_254_740_991L)
      when (intent.phase) {
        "freezing", "retired" -> require(active == intent.from && revision == intent.revision)
        "activated" -> require(active == intent.to && revision == intent.revision + 1)
        else -> error("invalid phase")
      }
      return ActiveAccess(active, revision, intent)
    }
  }
}

internal interface ActiveStore {
  fun activeRaw(): String?
  fun compareAndSetActive(expected: String?, next: String, retired: SwitchIntent?)
}

/** One owner per JS runtime. A committed switch always needs a fresh runtime before opening a new connection. */
internal class AccessOwner(private val storage: () -> ActiveStore) {
  private val born = epoch.get()
  private val initial by lazy { storage().activeRaw()?.let(ActiveAccess::parse) }
  @Volatile private var initializedManaged = false
  private var retired: SwitchIntent? = null
  private var switching: SwitchIntent? = null

  fun live() = born == epoch.get() && initial?.intent == null
  fun managed() = live() && initial?.permitsManaged() != false
  fun canPair() = live() && !initializedManaged && initial?.activeId == null
  fun canConnect(profile: String) = live() && initial?.permitsPersonal(profile, false) == true
  fun owns(ref: String) = canConnect("workbench:$ref") || canConnect("bot:$ref")

  fun commit(expected: String?, next: String) {
    val value = ActiveAccess.parse(next)
    val phase = value.intent?.phase
    if (phase == "freezing" || expected == null) check(live())
    if (phase != "freezing" && expected != null) check(retired != null)
    if (phase == "freezing") {
      check(storage().activeRaw() == expected)
      value.requireNext(expected?.let(ActiveAccess::parse), retired)
      // An I/O failure can mean the intent reached disk but its readback failed. Stay frozen either way.
      freeze(checkNotNull(value.intent))
    }
    storage().compareAndSetActive(expected, next, retired)
    if (expected == null && value.permitsManaged()) initializedManaged = true
  }

  private fun freeze(intent: SwitchIntent) {
    val previous = switching
    if (previous == null) {
      switching = intent
      epoch.incrementAndGet()
    } else check(previous.copy(phase = intent.phase) == intent)
  }

  fun retire(raw: String, stop: (String?) -> Unit) {
    val intent = checkNotNull(ActiveAccess.parse(raw).intent)
    check(storage().activeRaw() == raw)
    freeze(intent)
    stop(intent.from)
    check(storage().activeRaw() == raw)
    retired = intent
  }

  private companion object { val epoch = AtomicLong() }
}
