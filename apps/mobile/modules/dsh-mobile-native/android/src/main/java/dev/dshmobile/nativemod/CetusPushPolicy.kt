package dev.dshmobile.nativemod

import java.security.MessageDigest

/** Kept in sync with the data-only envelopes in mobile-protocol/src/{push,bot}.ts. */
internal object CetusPushPolicy {
  const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  const val MAX_WIRE_LIFETIME_MS = 35_000L // Gateway's 30s authorization window plus 5s skew.
  private const val DEDUP_LIFETIME_MS = 605_000L // The source event can be retried for up to ten minutes.
  const val MAX_SEEN = 2048
  val kinds = setOf("session/turn-ended", "approval/request", "question/request")
  const val MILESTONE = "bot/task-milestone"
  val taskKinds = setOf(MILESTONE, "bot/task-attention", "bot/task-result")
  val botKinds = setOf("bot/turn-ended", "bot/confirm-request", "bot/schedule-fired") + taskKinds
  val hostId = Regex("h_[0-9a-f]{32}")
  val botNodeId = Regex("bn_[0-9a-f]{32}")
  val botId = Regex("[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
  val botTarget = Regex("bot:bn_[0-9a-f]{32}:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
  val deviceId = Regex("d_[0-9a-f]{32}")
  val eventId = Regex("pe_[0-9a-f]{64}")
  val botEventId = Regex("bpe_[0-9a-f]{64}")
  val deliveryId = Regex("pd_[A-Za-z0-9_-]{32}")
  val botDeliveryId = Regex("bpd_[A-Za-z0-9_-]{32}")
  val subscriptionId = Regex("ps_[A-Za-z0-9_-]{32}")
  val botSubscriptionId = Regex("bps_[A-Za-z0-9_-]{32}")
  val registrationId = Regex("reg_[A-Za-z0-9_-]{21}[AQgw]")
  val accountId = Regex("acc_[A-Za-z0-9_-]{21}[AQgw]")
  val fingerprint = Regex("[0-9a-f]{64}")
  val token = Regex("[A-Za-z0-9_:.~-]{16,4096}")
  private val decimal = Regex("[1-9][0-9]{0,15}")
  private val fields = setOf("v", "deliveryId", "subscriptionId", "eventId", "channelGeneration", "expiresAt")

  fun botTargetKey(nodeId: String, botId: String): String {
    require(botNodeId.matches(nodeId) && this.botId.matches(botId)) { "Invalid bot push target identity" }
    return "bot:$nodeId:$botId"
  }

  fun parseBotTargetKey(targetId: String): Pair<String, String>? {
    if (!botTarget.matches(targetId)) return null
    val parts = targetId.split(':', limit = 3)
    return if (parts.size == 3) parts[1] to parts[2] else null
  }

  fun isBotTarget(targetId: String): Boolean = botTarget.matches(targetId)
  fun isValidTarget(targetId: String): Boolean = hostId.matches(targetId) || botTarget.matches(targetId)
  fun isBotDelivery(id: String): Boolean = botDeliveryId.matches(id)
  fun isValidDelivery(id: String): Boolean = deliveryId.matches(id) || botDeliveryId.matches(id)
  fun allowedKindsForTarget(targetId: String): Set<String> = if (isBotTarget(targetId)) botKinds else kinds

  data class Envelope(
    val deliveryId: String,
    val subscriptionId: String,
    val eventId: String,
    val channelGeneration: Long,
    val expiresAt: Long,
    val targetKind: String = "host",
  )

  data class Preference(val revision: Long, val kinds: Set<String>, val subscriptions: Map<String, String>? = null) {
    fun kindFor(id: String): String? = subscriptions?.entries?.singleOrNull { it.value == id }?.key?.takeIf { it in kinds }

    fun apply(revision: Long, subscriptions: Map<String, String>, isBot: Boolean = false): Preference? {
      val subRegex = if (isBot) botSubscriptionId else subscriptionId
      return copy(subscriptions = subscriptions).takeIf {
        revision == this.revision && subscriptions.keys == kinds &&
          subscriptions.values.all(subRegex::matches) && subscriptions.values.toSet().size == subscriptions.size &&
          (this.subscriptions == null || this.subscriptions == subscriptions)
      }
    }
  }

  fun envelope(data: Map<String, String>): Envelope? {
    if (data.keys != fields || data["v"] != "1") return null
    val rawDelivery = data.getValue("deliveryId")
    val rawSubscription = data.getValue("subscriptionId")
    val rawEvent = data.getValue("eventId")
    val isHost = deliveryId.matches(rawDelivery) && subscriptionId.matches(rawSubscription) && eventId.matches(rawEvent)
    val isBot = botDeliveryId.matches(rawDelivery) && botSubscriptionId.matches(rawSubscription) && botEventId.matches(rawEvent)
    if (!isHost && !isBot) return null
    return Envelope(
      rawDelivery,
      rawSubscription,
      rawEvent,
      parseDecimal(data.getValue("channelGeneration")) ?: return null,
      parseDecimal(data.getValue("expiresAt")) ?: return null,
      if (isBot) "bot" else "host",
    )
  }

  fun eligibleHost(
    message: Envelope, now: Long, loginExpiresAt: Long, activeGeneration: Long?,
    preferences: Map<String, Preference>,
  ): String? {
    val remaining = message.expiresAt - now
    if (now >= loginExpiresAt || message.channelGeneration != activeGeneration || remaining !in 1..MAX_WIRE_LIFETIME_MS) return null
    val expectBot = message.targetKind == "bot"
    return preferences.entries.singleOrNull { (targetId, preference) ->
      isBotTarget(targetId) == expectBot &&
        preference.kindFor(message.subscriptionId) in allowedKindsForTarget(targetId)
    }?.key
  }

  fun eligibleTarget(
    message: Envelope, now: Long, loginExpiresAt: Long, activeGeneration: Long?,
    preferences: Map<String, Preference>,
  ): String? = eligibleHost(message, now, loginExpiresAt, activeGeneration, preferences)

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
