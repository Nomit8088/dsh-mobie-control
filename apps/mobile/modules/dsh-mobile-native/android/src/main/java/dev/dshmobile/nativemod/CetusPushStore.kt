package dev.dshmobile.nativemod

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException

internal data class CetusPushScope(
  val scopeKey: String,
  val deviceId: String,
  val accountId: String,
  val loginSessionId: String,
  val registrationId: String,
  val registrationEpoch: Long,
  val absoluteExpiresAt: Long,
  val platformId: String,
  val platformOrigin: String,
) {
  fun toJson() = JSONObject(mapOf(
    "scopeKey" to scopeKey, "deviceId" to deviceId, "accountId" to accountId, "loginSessionId" to loginSessionId,
    "registrationId" to registrationId, "registrationEpoch" to registrationEpoch, "absoluteExpiresAt" to absoluteExpiresAt,
    "platformId" to platformId, "platformOrigin" to platformOrigin,
  ))

  companion object {
    fun parse(obj: JSONObject): CetusPushScope = with(CetusPushPolicy) {
      val scope = CetusPushScope(
        obj.getString("scopeKey"), obj.getString("deviceId"), obj.getString("accountId"), obj.getString("loginSessionId"),
        obj.getString("registrationId"), requireNotNull(positiveInteger(obj.get("registrationEpoch"))),
        requireNotNull(positiveInteger(obj.get("absoluteExpiresAt"))), obj.getString("platformId"), obj.getString("platformOrigin"),
      )
      require(fingerprint.matches(scope.scopeKey) && deviceId.matches(scope.deviceId) && accountId.matches(scope.accountId) &&
        registrationId.matches(scope.registrationId) && cleanText(scope.loginSessionId, 128) && cleanText(scope.platformId, 128) &&
        scope.platformOrigin.startsWith("https://") && cleanText(scope.platformOrigin, 512))
      scope
    }

    private fun cleanText(value: String, max: Int): Boolean =
      value.length in 1..max && value == value.trim() && value.none(Char::isISOControl)
  }
}

internal data class CetusPushClock(val wall: Long, val elapsed: Long, val bootCount: Int) {
  fun now(context: Context): Long? {
    val current = read(context)
    if (current.bootCount != bootCount || current.elapsed < elapsed) return null
    if (bootCount == -1 && kotlin.math.abs((current.wall - current.elapsed) - (wall - elapsed)) > 120_000L) return null
    return maxOf(current.wall, wall + current.elapsed - elapsed)
  }

  companion object {
    fun read(context: Context) = CetusPushClock(System.currentTimeMillis(), SystemClock.elapsedRealtime(),
      runCatching { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1) }.getOrDefault(-1))
  }
}

internal data class CetusPushOpen(
  val token: String,
  val hostId: String,
  val subscriptionId: String,
  val eventKey: String,
  val expiresAt: Long,
  val tapped: Boolean = false,
)

internal data class CetusPushState(
  val scope: CetusPushScope? = null,
  val clock: CetusPushClock? = null,
  val tokenVersion: String? = null,
  val rejectedTokenVersion: String? = null,
  val generationFloor: Long = 0,
  val preparedGeneration: Long? = null,
  val activeGeneration: Long? = null,
  val preferences: Map<String, CetusPushPolicy.Preference> = emptyMap(),
  val seen: Map<String, Long> = emptyMap(),
  // Keyed by the opaque deliveryId. The random token is the only identifier put into an Intent.
  val opens: Map<String, CetusPushOpen> = emptyMap(),
  val privacyMode: String = "source",
  val targetLabels: Map<String, String> = emptyMap(),
  val deliveryRules: CetusPushPolicy.DeliveryRules? = null,
) {
  fun discardChannel(): CetusPushState = copy(preparedGeneration = null, activeGeneration = null,
    preferences = preferences.mapValues { (_, value) -> value.copy(subscriptions = null) }, opens = emptyMap())
}

/** App-private, excluded from Android backup. Firebase tokens and login credentials are never copied here. */
internal class CetusPushStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "cetus-push-v1.json"))

  fun read(): CetusPushState {
    val raw = try { file.openRead().use { it.reader().readText() } }
    catch (error: FileNotFoundException) {
      if (file.baseFile.exists()) throw error
      return CetusPushState()
    }
    val obj = JSONObject(raw)
    check(obj.getInt("version") == 1)
    val scope = obj.optJSONObject("scope")?.let(CetusPushScope::parse)
    val clock = obj.optJSONObject("clock")?.let { CetusPushClock(it.getLong("wall"), it.getLong("elapsed"), it.getInt("bootCount")) }
    val tokenVersion = obj.opt("tokenVersion") as? String
    val rejected = obj.opt("rejectedTokenVersion") as? String
    val floor = obj.getLong("generationFloor")
    val prepared = CetusPushPolicy.positiveInteger(obj.opt("preparedGeneration"))
    val active = CetusPushPolicy.positiveInteger(obj.opt("activeGeneration"))
    check((scope == null) == (clock == null) && (tokenVersion == null || CetusPushPolicy.fingerprint.matches(tokenVersion)) &&
      (rejected == null || CetusPushPolicy.fingerprint.matches(rejected) && (rejected != tokenVersion || active == null && prepared == null)) &&
      floor in 0..CetusPushPolicy.MAX_SAFE_INTEGER && (prepared == null || prepared == floor) &&
      (active == null || active == floor && prepared == null) &&
      (active == null && prepared == null || scope != null && tokenVersion != null))
    val preferences = obj.getJSONObject("preferences").decode(MAX_HOSTS) { targetId, value ->
      check(CetusPushPolicy.isValidTarget(targetId) && value is JSONObject)
      val isBot = CetusPushPolicy.isBotTarget(targetId)
      val isGroup = CetusPushPolicy.isGroupTarget(targetId)
      val allowedKinds = CetusPushPolicy.allowedKindsForTarget(targetId)
      val revision = requireNotNull(CetusPushPolicy.positiveInteger(value.get("revision")))
      val kinds = value.getJSONArray("kinds").let { array ->
        check(array.length() <= allowedKinds.size)
        (0 until array.length()).map { array.getString(it) }.toSet().also {
          check(it.size == array.length() && allowedKinds.containsAll(it))
        }
      }
      val intent = CetusPushPolicy.Preference(revision, kinds)
      value.optJSONObject("subscriptions")?.let { subscriptions ->
        check(active != null)
        requireNotNull(intent.apply(revision, subscriptions.decode(allowedKinds.size) { _, id -> id as String }, isBot = isBot, isGroup = isGroup))
      } ?: intent
    }
    val seen = obj.getJSONObject("seen").decode(CetusPushPolicy.MAX_SEEN) { key, value ->
      check(CetusPushPolicy.fingerprint.matches(key))
      requireNotNull(CetusPushPolicy.positiveInteger(value))
    }
    val opens = obj.getJSONObject("opens").decode(MAX_OPENS) { deliveryId, value ->
      check(active != null && CetusPushPolicy.isValidDelivery(deliveryId) && value is JSONObject)
      val eventKey = value.getString("eventKey")
      check(CetusPushPolicy.fingerprint.matches(eventKey))
      CetusPushOpen(value.getString("token"), value.getString("hostId"), value.getString("subscriptionId"), eventKey,
        value.getLong("expiresAt"), value.getBoolean("tapped"))
    }
    val rawPrivacy = obj.optString("privacyMode", "source")
    val privacyMode = if (rawPrivacy == "hidden" || rawPrivacy == "source") rawPrivacy else "source"
    val targetLabels = obj.optJSONObject("targetLabels")?.let { labelsObj ->
      val raw = labelsObj.decode(CetusPushPolicy.MAX_TARGET_LABELS) { _, value -> value as String }
      CetusPushPolicy.sanitizeTargetLabels(raw)
    } ?: emptyMap()
    val rules = obj.optJSONObject("deliveryRules")?.let(::parseDeliveryRules)
    return CetusPushState(scope, clock, tokenVersion, rejected, floor, prepared, active, preferences, seen, opens, privacyMode, targetLabels, rules)
  }

  fun write(state: CetusPushState) {
    val obj = JSONObject().put("version", 1).put("scope", state.scope?.toJson())
      .put("clock", state.clock?.let { JSONObject(mapOf("wall" to it.wall, "elapsed" to it.elapsed, "bootCount" to it.bootCount)) })
      .put("tokenVersion", state.tokenVersion).put("rejectedTokenVersion", state.rejectedTokenVersion)
      .put("generationFloor", state.generationFloor)
      .put("preparedGeneration", state.preparedGeneration).put("activeGeneration", state.activeGeneration)
      .put("preferences", JSONObject(state.preferences.mapValues { (_, preference) ->
        JSONObject().put("revision", preference.revision).put("kinds", JSONArray(preference.kinds.toList()))
          .put("subscriptions", preference.subscriptions?.let(::JSONObject))
      }))
      .put("seen", JSONObject(state.seen))
      .put("opens", JSONObject(state.opens.mapValues { (_, open) ->
        JSONObject().put("token", open.token).put("hostId", open.hostId).put("subscriptionId", open.subscriptionId)
          .put("eventKey", open.eventKey).put("expiresAt", open.expiresAt).put("tapped", open.tapped)
      }))
      .put("privacyMode", state.privacyMode)
      .put("targetLabels", JSONObject(state.targetLabels))
      .put("deliveryRules", state.deliveryRules?.let {
        JSONObject().put("enabled", it.enabled).put("quietHoursEnabled", it.quietHoursEnabled)
          .put("startMinute", it.startMinute).put("endMinute", it.endMinute)
          .put("allowUrgentBypass", it.allowUrgentBypass).put("muted", JSONObject(it.muted))
      })
    val stream = file.startWrite()
    try {
      stream.write(obj.toString().toByteArray(Charsets.UTF_8))
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  private fun <T> JSONObject.decode(max: Int, parse: (String, Any) -> T): Map<String, T> {
    check(length() <= max)
    return keys().asSequence().associateWith { parse(it, get(it)) }
  }

  companion object {
    fun parseDeliveryRules(obj: JSONObject): CetusPushPolicy.DeliveryRules {
      val muted = obj.getJSONObject("muted")
      require(muted.length() <= MAX_HOSTS)
      return CetusPushPolicy.DeliveryRules(obj.getBoolean("enabled"), obj.getBoolean("quietHoursEnabled"),
        obj.getInt("startMinute"), obj.getInt("endMinute"), obj.getBoolean("allowUrgentBypass"),
        muted.keys().asSequence().associateWith { muted.get(it) as Boolean })
    }
    const val MAX_HOSTS = 256
    const val MAX_OPENS = 64
  }
}
