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
  }
}
