package dev.dshmobile.nativemod

object CetusPushPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    val now = 1_800_000_000_000L
    val host = "h_" + "23".repeat(16)
    val otherHost = "h_" + "54".repeat(16)
    val scope = "ab".repeat(32)
    val otherScope = "cd".repeat(32)
    val subscription = "ps_" + "s".repeat(32)
    val kind = "session/turn-ended"
    val wire = mapOf("v" to "1", "eventId" to "pe_" + "ab".repeat(32), "deliveryId" to "pd_" + "d".repeat(32),
      "subscriptionId" to subscription, "channelGeneration" to "2", "expiresAt" to (now + 30_000).toString())
    val message = checkNotNull(CetusPushPolicy.envelope(wire))
    for (invalid in listOf(wire - "deliveryId", wire + ("title" to "sensitive"), wire + ("v" to "2"),
      wire + ("eventId" to "pe_OLD"), wire + ("channelGeneration" to "02"), wire + ("channelGeneration" to "+2"),
      wire + ("expiresAt" to "9007199254740992"))) {
      check(CetusPushPolicy.envelope(invalid) == null)
    }
    println("PASS exact data-only envelope, opaque IDs, and canonical timestamps")

    val preference = CetusPushPolicy.Preference(1, setOf(kind))
    val subscriptions = mapOf(kind to subscription)
    val enabled = checkNotNull(preference.apply(1, subscriptions))
    val deny = CetusPushPolicy.Preference(2, emptySet())
    check(deny.apply(1, subscriptions) == null)
    check(deny.apply(2, subscriptions) == null)
    check(deny.apply(2, emptyMap())?.subscriptions == emptyMap<String, String>())
    check(enabled.apply(1, mapOf(kind to "ps_" + "x".repeat(32))) == null)
    val active = mapOf(host to enabled)
    check(CetusPushPolicy.eligibleHost(message, now, now + 30_000, 2, active) == host)
    check(CetusPushPolicy.eligibleHost(message, now, now + 30_000, 1, active) == null)
    check(CetusPushPolicy.eligibleHost(message, now, now, 2, active) == null)
    check(CetusPushPolicy.eligibleHost(message.copy(expiresAt = now), now, now + 30_000, 2, active) == null)
    check(CetusPushPolicy.eligibleHost(message.copy(expiresAt = now + 35_001), now, now + 30_000, 2, active) == null)
    check(CetusPushPolicy.eligibleHost(message, now, now + 30_000, 2, mapOf(host to deny)) == null)
    check(CetusPushPolicy.eligibleHost(message, now, now + 30_000, 2, mapOf(host to enabled, otherHost to enabled)) == null)
    println("PASS expiry, login, generation, known subscription and enable/disable revision fences")

    val providerKey = CetusPushPolicy.dedupKey(scope, host, message.eventId)
    val onlineKey = CetusPushPolicy.dedupKey(scope, host, wire.getValue("eventId"))
    val seen = checkNotNull(CetusPushPolicy.claim(emptyMap(), providerKey, now))
    check(CetusPushPolicy.claim(seen, onlineKey, now + 600_000) == null)
    check(CetusPushPolicy.claim(seen, onlineKey, now + 605_000) != null)
    check(CetusPushPolicy.claim(seen, CetusPushPolicy.dedupKey(scope, otherHost, message.eventId), now) != null)
    check(CetusPushPolicy.claim(seen, CetusPushPolicy.dedupKey(otherScope, host, message.eventId), now) != null)
    val full = (1..CetusPushPolicy.MAX_SEEN).associate { "event-$it" to now + 1 }
    check(CetusPushPolicy.claim(full, onlineKey, now) == null)
    check(CetusPushPolicy.claim(full, onlineKey, now + 1)?.size == 1)
    println("PASS shared online and provider dedup, scope partitioning, and bounded retention")

    // M4 Bot push envelope & policy tests (bpd_ / bps_ / bpe_)
    val nodeId = "bn_" + "7a".repeat(16)
    val botId = "research-bot"
    val botTarget = CetusPushPolicy.botTargetKey(nodeId, botId)
    val rules = CetusPushPolicy.DeliveryRules(false, true, 23 * 60, 8 * 60, true, emptyMap())
    check(rules.suppress(botTarget, "bot/task-result", 23 * 60))
    check(rules.suppress(botTarget, "bot/task-attention", 479))
    check(!rules.suppress(botTarget, "bot/task-result", 480))
    check(!rules.suppress(botTarget, "bot/confirm-request", 0))
    check(rules.copy(muted = mapOf(botTarget to false)).suppress(botTarget, "bot/confirm-request", 0))
    check(rules.copy(enabled = true).suppress(botTarget, "bot/task-milestone", 800))
    check(rules.copy(allowUrgentBypass = false).suppress(host, "approval/request", 0))
    val shared = CetusPushPolicy.groupTargetKey(nodeId, "shared", true)
    check(!rules.copy(muted = mapOf(shared to true)).suppress(shared, "bot/group-mention", 720))
    check(rules.copy(muted = mapOf(shared to true)).suppress(shared, "bot/group-mention", 0))
    println("PASS target mute, approval-only bypass and overnight delivery policy")
    check(CetusPushPolicy.isBotTarget(botTarget) && CetusPushPolicy.isValidTarget(botTarget))
    check(CetusPushPolicy.parseBotTargetKey(botTarget) == (nodeId to botId))
    val botSub = "bps_" + "b".repeat(32)
    val botKind = "bot/confirm-request"
    val botWire = mapOf(
      "v" to "1",
      "eventId" to "bpe_" + "ef".repeat(32),
      "deliveryId" to "bpd_" + "c".repeat(32),
      "subscriptionId" to botSub,
      "channelGeneration" to "3",
      "expiresAt" to (now + 30_000).toString(),
    )
    val botMessage = checkNotNull(CetusPushPolicy.envelope(botWire))
    check(botMessage.targetKind == "bot")
    check(CetusPushPolicy.isBotDelivery(botMessage.deliveryId))
    // Mixed host/bot prefixes must always be rejected (never cross-contaminate DSH & Bot push).
    for (mixed in listOf(
      botWire + ("deliveryId" to "pd_" + "d".repeat(32)),
      botWire + ("subscriptionId" to subscription),
      botWire + ("eventId" to "pe_" + "ab".repeat(32)),
      wire + ("deliveryId" to "bpd_" + "c".repeat(32)),
      botWire + ("body" to "leaked-text"),
    )) {
      check(CetusPushPolicy.envelope(mixed) == null)
    }
    val botPref = CetusPushPolicy.Preference(1, setOf(botKind))
    check(botPref.apply(1, mapOf(botKind to subscription), isBot = true) == null)
    val botEnabled = checkNotNull(botPref.apply(1, mapOf(botKind to botSub), isBot = true))
    val combinedPrefs = mapOf(host to enabled, botTarget to botEnabled)
    check(CetusPushPolicy.eligibleTarget(botMessage, now, now + 30_000, 3, combinedPrefs) == botTarget)
    check(CetusPushPolicy.eligibleTarget(botMessage, now, now + 30_000, 2, combinedPrefs) == null)
    check(CetusPushPolicy.eligibleTarget(botMessage.copy(expiresAt = now), now, now + 30_000, 3, combinedPrefs) == null)
    // DSH envelope cannot match bot subscription and vice versa.
    check(CetusPushPolicy.eligibleTarget(message, now, now + 30_000, 2, mapOf(botTarget to botEnabled)) == null)
    check(CetusPushPolicy.eligibleTarget(botMessage, now, now + 30_000, 3, mapOf(host to enabled)) == null)
    val botDedupKey = CetusPushPolicy.dedupKey(scope, botTarget, botMessage.eventId)
    val botSeen = checkNotNull(CetusPushPolicy.claim(seen, botDedupKey, now))
    check(CetusPushPolicy.claim(botSeen, botDedupKey, now + 1000) == null)
    println("PASS bot push envelope (bpe_/bpd_/bps_), prefix isolation, scope fence, and dedup")
    val tasks = listOf("bot/task-milestone", "bot/task-attention", "bot/task-result")
    val ids = tasks.mapIndexed { i, key -> key to "bps_" + i.toString().repeat(32) }.toMap()
    val requested = CetusPushPolicy.Preference(3, tasks.toSet())
    check(requested.apply(3, ids - tasks.first(), true) == null)
    check(requested.apply(3, ids.mapValues { botSub }, true) == null)
    val confirmed = checkNotNull(requested.apply(3, ids, true))
    check(confirmed.kindFor(botSub) == null)
    for ((key, id) in ids) {
      check(confirmed.kindFor(id) == key)
      check((confirmed.kindFor(id) == CetusPushPolicy.MILESTONE) == (key == "bot/task-milestone"))
      val task = botMessage.copy(subscriptionId = id)
      check(CetusPushPolicy.eligibleTarget(task, now, now + 30_000, 3, mapOf(botTarget to confirmed)) == botTarget)
      check(CetusPushPolicy.eligibleTarget(task, now, now + 30_000, 3, mapOf(botTarget to requested)) == null)
    }
    println("PASS unique registered task subscription maps only milestones to silent delivery")

    // CET-19 Stage 2: 3-track group prefix isolation (bge_/bgd_/bgs_), shared vs personal kinds, and 2-tier privacy.
    val personalGroupId = "grp_personal.01"
    val sharedGroupId = "grp_shared_02"
    val personalTarget = CetusPushPolicy.groupTargetKey(nodeId, personalGroupId, shared = false)
    val sharedTarget = CetusPushPolicy.groupTargetKey(nodeId, sharedGroupId, shared = true)
    check(CetusPushPolicy.isGroupTarget(personalTarget) && CetusPushPolicy.isGroupTarget(sharedTarget))
    check(CetusPushPolicy.parseGroupTargetKey(personalTarget) == Triple(nodeId, personalGroupId, false))
    check(CetusPushPolicy.parseGroupTargetKey(sharedTarget) == Triple(nodeId, sharedGroupId, true))
    check("bot/group-confirm-request" in CetusPushPolicy.allowedKindsForTarget(personalTarget))
    check("bot/group-confirm-request" !in CetusPushPolicy.allowedKindsForTarget(sharedTarget))

    val groupSub = "bgs_" + "g".repeat(32)
    val groupMentionSub = "bgs_" + "m".repeat(32)
    val groupWire = mapOf(
      "v" to "1",
      "eventId" to "bge_" + "12".repeat(32),
      "deliveryId" to "bgd_" + "k".repeat(32),
      "subscriptionId" to groupSub,
      "channelGeneration" to "4",
      "expiresAt" to (now + 30_000).toString(),
    )
    val groupMessage = checkNotNull(CetusPushPolicy.envelope(groupWire))
    check(groupMessage.targetKind == "group")
    check(CetusPushPolicy.isGroupDelivery(groupMessage.deliveryId))
    check(CetusPushPolicy.isValidEventIdForTarget(personalTarget, groupMessage.eventId))
    check(!CetusPushPolicy.isValidEventIdForTarget(botTarget, groupMessage.eventId))
    check(!CetusPushPolicy.isValidEventIdForTarget(host, groupMessage.eventId))
    check(!CetusPushPolicy.isValidEventIdForTarget(sharedTarget, botMessage.eventId))
    check(!CetusPushPolicy.isValidEventIdForTarget(sharedTarget, message.eventId))

    // Reject EVERY cross-track prefix mix across DSH (pe_/pd_/ps_), Bot (bpe_/bpd_/bps_), and Group (bge_/bgd_/bgs_).
    for (mixed in listOf(
      groupWire + ("deliveryId" to "pd_" + "d".repeat(32)),
      groupWire + ("deliveryId" to "bpd_" + "c".repeat(32)),
      groupWire + ("subscriptionId" to subscription),
      groupWire + ("subscriptionId" to botSub),
      groupWire + ("eventId" to "pe_" + "ab".repeat(32)),
      groupWire + ("eventId" to "bpe_" + "ef".repeat(32)),
      wire + ("deliveryId" to "bgd_" + "k".repeat(32)),
      botWire + ("subscriptionId" to groupSub),
      botWire + ("eventId" to "bge_" + "12".repeat(32)),
    )) {
      check(CetusPushPolicy.envelope(mixed) == null)
    }

    val groupPref = CetusPushPolicy.Preference(1, setOf("bot/group-message", "bot/group-mention"))
    check(groupPref.apply(1, mapOf("bot/group-message" to botSub, "bot/group-mention" to groupMentionSub), isGroup = true) == null)
    val groupEnabled = checkNotNull(groupPref.apply(1, mapOf("bot/group-message" to groupSub, "bot/group-mention" to groupMentionSub), isGroup = true))
    val allPrefs = mapOf(host to enabled, botTarget to botEnabled, sharedTarget to groupEnabled)
    check(CetusPushPolicy.eligibleTarget(groupMessage, now, now + 30_000, 4, allPrefs) == sharedTarget)
    check(CetusPushPolicy.eligibleTarget(groupMessage, now, now + 30_000, 3, allPrefs) == null)
    check(CetusPushPolicy.eligibleTarget(groupMessage, now, now + 30_000, 4, mapOf(host to enabled, botTarget to botEnabled)) == null)
    check(CetusPushPolicy.eligibleTarget(botMessage, now, now + 30_000, 3, mapOf(sharedTarget to groupEnabled)) == null)
    val groupDedupKey = CetusPushPolicy.dedupKey(scope, sharedTarget, groupMessage.eventId)
    val groupSeen = checkNotNull(CetusPushPolicy.claim(botSeen, groupDedupKey, now))
    check(CetusPushPolicy.claim(groupSeen, groupDedupKey, now + 600_000) == null)
    check(CetusPushPolicy.claim(groupSeen, groupDedupKey, now + 605_000) != null)
    println("PASS 3-track group prefix isolation (bge_/bgd_/bgs_), shared kind gate, and 605s dedup")

    // Unlocked 2-tier privacy and label sanitization; lockscreen text stays permanently fixed.
    check(CetusPushPolicy.LOCKSCREEN_TEXT == "Cetus 有新提醒")
    check(CetusPushPolicy.resolveUnlockedNotificationContent("hidden", "秘密群名", "bot/group-mention") == ("Cetus 有新提醒" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", null, "bot/group-mention") == ("Cetus 有新提醒" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", "bad\nline", "bot/group-mention") == ("Cetus 有新提醒" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", "研发协作群", "bot/group-mention") == ("研发协作群 · 有人 @ 你" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", "助手", "bot/confirm-request") == ("助手 · 等待确认" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", "助手", "bot/task-result") == ("助手 · 任务有新结果" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("source", "助手", "bot/task-attention") == ("助手 · 任务需要关注" to null))
    check(CetusPushPolicy.resolveUnlockedNotificationContent("hidden", "助手", "bot/task-result") == (CetusPushPolicy.LOCKSCREEN_TEXT to null))
    val overlong = "名".repeat(100)
    val sanitized = CetusPushPolicy.sanitizeTargetLabels(mapOf(
      sharedTarget to overlong,
      "invalid:key" to "drop",
      botTarget to "ctrl\u0007name",
    ))
    check(sanitized.keys == setOf(sharedTarget))
    check(sanitized.getValue(sharedTarget).length == CetusPushPolicy.MAX_TARGET_LABEL_LENGTH)
    println("PASS 2-tier unlocked privacy content, label sanitization, and fixed lockscreen text")
  }
}
