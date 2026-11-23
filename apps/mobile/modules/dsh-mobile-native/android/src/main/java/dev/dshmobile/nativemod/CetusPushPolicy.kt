package dev.dshmobile.nativemod

import java.security.MessageDigest

/** Kept in sync with the data-only envelope in mobile-protocol/src/push.ts. */
internal object CetusPushPolicy {
  const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  const val MAX_WIRE_LIFETIME_MS = 35_000L // Gateway's 30s authorization window plus 5s skew.
  private const val DEDUP_LIFETIME_MS = 605_000L // The source event can be retried for up to ten minutes.
  const val MAX_SEEN = 2048
  val kinds = setOf("session/turn-ended", "approval/request", "question/request")
  val hostId = Regex("h_[0-9a-f]{32}")
  val deviceId = Regex("d_[0-9a-f]{32}")
  val eventId = Regex("pe_[0-9a-f]{64}")
  val deliveryId = Regex("pd_[A-Za-z0-9_-]{32}")
  val subscriptionId = Regex("ps_[A-Za-z0-9_-]{32}")
  val registrationId = Regex("reg_[A-Za-z0-9_-]{21}[AQgw]")
  val accountId = Regex("acc_[A-Za-z0-9_-]{21}[AQgw]")
  val fingerprint = Regex("[0-9a-f]{64}")
  val token = Regex("[A-Za-z0-9_:.~-]{16,4096}")
  private val decimal = Regex("[1-9][0-9]{0,15}")
  private val fields = setOf("v", "deliveryId", "subscriptionId", "eventId", "channelGeneration", "expiresAt")

  data class Envelope(
    val deliveryId: String,
    val subscriptionId: String,
    val eventId: String,
    val channelGeneration: Long,
    val expiresAt: Long,
  )

  data class Preference(val revision: Long, val kinds: Set<String>, val subscriptions: Map<String, String>? = null) {
    fun apply(revision: Long, subscriptions: Map<String, String>): Preference? =
      copy(subscriptions = subscriptions).takeIf {
        revision == this.revision && subscriptions.keys == kinds &&
          subscriptions.values.all(subscriptionId::matches) && subscriptions.values.toSet().size == subscriptions.size &&
          (this.subscriptions == null || this.subscriptions == subscriptions)
      }
  }

  fun envelope(data: Map<String, String>): Envelope? {
    if (data.keys != fields || data["v"] != "1") return null
    return Envelope(
      data.getValue("deliveryId").takeIf(deliveryId::matches) ?: return null,
      data.getValue("subscriptionId").takeIf(subscriptionId::matches) ?: return null,
      data.getValue("eventId").takeIf(eventId::matches) ?: return null,
      parseDecimal(data.getValue("channelGeneration")) ?: return null,
      parseDecimal(data.getValue("expiresAt")) ?: return null,
    )
  }

  fun eligibleHost(
    message: Envelope, now: Long, loginExpiresAt: Long, activeGeneration: Long?,
    preferences: Map<String, Preference>,
  ): String? {
    val remaining = message.expiresAt - now
    if (now >= loginExpiresAt || message.channelGeneration != activeGeneration || remaining !in 1..MAX_WIRE_LIFETIME_MS) return null
    return preferences.entries.singleOrNull { (_, preference) ->
      preference.subscriptions?.any { (kind, id) -> kind in preference.kinds && id == message.subscriptionId } == true
    }?.key
  }

  fun dedupKey(scope: String, host: String, event: String): String = digest("$scope:$host:$event")

  fun claim(seen: Map<String, Long>, key: String, now: Long): Map<String, Long>? {
    if ((seen[key] ?: 0) > now) return null
    val retained = seen.filterValues { it > now }
    if (retained.size >= MAX_SEEN) return null
    return retained + (key to now + DEDUP_LIFETIME_MS)
  }

  fun digest(value: String): String = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
    .joinToString("") { "%02x".format(it) }

  fun positiveInteger(value: Any?): Long? {
    val number = value as? Number ?: return null
    val integer = number.toLong()
    return integer.takeIf { it in 1..MAX_SAFE_INTEGER && it.toDouble() == number.toDouble() }
  }

  private fun parseDecimal(value: String): Long? =
    value.takeIf(decimal::matches)?.toLongOrNull()?.takeIf { it <= MAX_SAFE_INTEGER }
}
