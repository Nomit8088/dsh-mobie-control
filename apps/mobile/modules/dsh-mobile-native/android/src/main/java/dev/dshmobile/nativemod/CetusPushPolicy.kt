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
  const val LOCKSCREEN_TEXT = "Cetus 有新提醒"
  const val MAX_TARGET_LABELS = 256
  const val MAX_TARGET_LABEL_LENGTH = 64
  data class DeliveryRules(
    val enabled: Boolean,
    val quietHoursEnabled: Boolean,
    val startMinute: Int,
    val endMinute: Int,
    val allowUrgentBypass: Boolean,
    val muted: Map<String, Boolean>, // target -> permit explicit shared-group mention
  ) {
    init {
      require(startMinute in 0..1439 && endMinute in 0..1439 && muted.size <= 256 && muted.keys.all(::isValidTarget))
    }

    fun suppress(target: String, kind: String, minute: Int): Boolean {
      if (target in muted && !(target.startsWith("shared:") && kind == "bot/group-mention" && muted[target] == true)) return true
      // A generic task attention event can also mean a failed run. Only proven requests bypass DND.
      if (allowUrgentBypass && kind in setOf("approval/request", "question/request", "bot/confirm-request", "bot/group-confirm-request")) return false
      val inWindow = if (startMinute <= endMinute) minute in startMinute until endMinute else minute >= startMinute || minute < endMinute
      return enabled || quietHoursEnabled && inWindow
    }
  }
  val taskKinds = setOf(MILESTONE, "bot/task-attention", "bot/task-result")
  val botKinds = setOf("bot/turn-ended", "bot/confirm-request", "bot/schedule-fired") + taskKinds
  val sharedGroupKinds = setOf("bot/group-message", "bot/group-mention")
  val groupKinds = sharedGroupKinds + "bot/group-confirm-request"
  val hostId = Regex("h_[0-9a-f]{32}")
  val botNodeId = Regex("bn_[0-9a-f]{32}")
  val botId = Regex("[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
  val groupId = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}")
  val botTarget = Regex("bot:bn_[0-9a-f]{32}:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
  val groupTarget = Regex("(group|shared):bn_[0-9a-f]{32}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}")
  val deviceId = Regex("d_[0-9a-f]{32}")
  val eventId = Regex("pe_[0-9a-f]{64}")
  val botEventId = Regex("bpe_[0-9a-f]{64}")
  val groupEventId = Regex("bge_[0-9a-f]{64}")
  val deliveryId = Regex("pd_[A-Za-z0-9_-]{32}")
  val botDeliveryId = Regex("bpd_[A-Za-z0-9_-]{32}")
  val groupDeliveryId = Regex("bgd_[A-Za-z0-9_-]{32}")
  val subscriptionId = Regex("ps_[A-Za-z0-9_-]{32}")
  val botSubscriptionId = Regex("bps_[A-Za-z0-9_-]{32}")
  val groupSubscriptionId = Regex("bgs_[A-Za-z0-9_-]{32}")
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

  fun groupTargetKey(nodeId: String, groupId: String, shared: Boolean): String {
    require(botNodeId.matches(nodeId) && this.groupId.matches(groupId)) { "Invalid group push target identity" }
    return "${if (shared) "shared" else "group"}:$nodeId:$groupId"
  }

  fun parseGroupTargetKey(targetId: String): Triple<String, String, Boolean>? {
    if (!groupTarget.matches(targetId)) return null
    val parts = targetId.split(':', limit = 3)
    return if (parts.size == 3) Triple(parts[1], parts[2], parts[0] == "shared") else null
  }

  fun isBotTarget(targetId: String): Boolean = botTarget.matches(targetId)
  fun isGroupTarget(targetId: String): Boolean = groupTarget.matches(targetId)
  fun isValidTarget(targetId: String): Boolean =
    hostId.matches(targetId) || botTarget.matches(targetId) || groupTarget.matches(targetId)
  fun isBotDelivery(id: String): Boolean = botDeliveryId.matches(id)
  fun isGroupDelivery(id: String): Boolean = groupDeliveryId.matches(id)
  fun isValidDelivery(id: String): Boolean =
    deliveryId.matches(id) || botDeliveryId.matches(id) || groupDeliveryId.matches(id)

  fun isValidEventIdForTarget(targetId: String, rawEventId: String): Boolean = when {
    hostId.matches(targetId) -> eventId.matches(rawEventId)
    botTarget.matches(targetId) -> botEventId.matches(rawEventId)
    groupTarget.matches(targetId) -> groupEventId.matches(rawEventId)
    else -> false
  }

  fun allowedKindsForTarget(targetId: String): Set<String> = when {
    isBotTarget(targetId) -> botKinds
    isGroupTarget(targetId) -> if (targetId.startsWith("shared:")) sharedGroupKinds else groupKinds
    else -> kinds
  }

  fun sanitizeTargetLabel(raw: String?): String? {
    val trimmed = raw?.trim() ?: return null
    if (trimmed.isEmpty() || trimmed.any(Char::isISOControl)) return null
    val count = trimmed.codePointCount(0, trimmed.length)
    return if (count <= MAX_TARGET_LABEL_LENGTH) trimmed
    else trimmed.substring(0, trimmed.offsetByCodePoints(0, MAX_TARGET_LABEL_LENGTH))
  }

  fun sanitizeTargetLabels(raw: Map<String, String>): Map<String, String> {
    val result = LinkedHashMap<String, String>()
    for ((targetId, label) in raw) {
      if (!isValidTarget(targetId)) continue
      val clean = sanitizeTargetLabel(label) ?: continue
      result[targetId] = clean
      if (result.size >= MAX_TARGET_LABELS) break
    }
    return result
  }

  private fun kindDisplayLabel(kind: String): String = when (kind) {
    "approval/request" -> "等待审批"
    "question/request" -> "等待回答"
    "session/turn-ended" -> "回合已结束"
    "bot/turn-ended" -> "回合已结束"
    "bot/confirm-request" -> "等待确认"
    "bot/schedule-fired" -> "定时任务已触发"
    "bot/task-milestone" -> "任务阶段进展"
    "bot/task-attention" -> "任务需要关注"
    "bot/task-result" -> "任务有新结果"
    "bot/group-message" -> "新消息"
    "bot/group-mention" -> "有人 @ 你"
    "bot/group-confirm-request" -> "等待确认"
    else -> "有新提醒"
  }

  /** Unlocked notification text only. Lockscreen publicVersion MUST always stay fixed LOCKSCREEN_TEXT. */
  fun resolveUnlockedNotificationContent(privacyMode: String, targetLabel: String?, kind: String): Pair<String, String?> {
    if (privacyMode != "source") return LOCKSCREEN_TEXT to null
    val safeLabel = sanitizeTargetLabel(targetLabel) ?: return LOCKSCREEN_TEXT to null
    return "$safeLabel · ${kindDisplayLabel(kind)}" to null
  }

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

    fun apply(revision: Long, subscriptions: Map<String, String>, isBot: Boolean = false, isGroup: Boolean = false): Preference? {
      val subRegex = when {
        isGroup -> groupSubscriptionId
        isBot -> botSubscriptionId
        else -> subscriptionId
      }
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
    val isGroup = groupDeliveryId.matches(rawDelivery) && groupSubscriptionId.matches(rawSubscription) && groupEventId.matches(rawEvent)
    if (!isHost && !isBot && !isGroup) return null
    val targetKind = when {
      isGroup -> "group"
      isBot -> "bot"
      else -> "host"
    }
    return Envelope(
      rawDelivery,
      rawSubscription,
      rawEvent,
      parseDecimal(data.getValue("channelGeneration")) ?: return null,
      parseDecimal(data.getValue("expiresAt")) ?: return null,
      targetKind,
    )
  }

  fun eligibleHost(
    message: Envelope, now: Long, loginExpiresAt: Long, activeGeneration: Long?,
    preferences: Map<String, Preference>,
  ): String? {
    val remaining = message.expiresAt - now
    if (now >= loginExpiresAt || message.channelGeneration != activeGeneration || remaining !in 1..MAX_WIRE_LIFETIME_MS) return null
    return preferences.entries.singleOrNull { (targetId, preference) ->
      val targetKind = when {
        isGroupTarget(targetId) -> "group"
        isBotTarget(targetId) -> "bot"
        else -> "host"
      }
      targetKind == message.targetKind &&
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
