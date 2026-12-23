package dev.dshmobile.nativemod

import org.junit.Assert.*
import org.junit.Test

class ApprovalTapInboxTest {
  private val login = "1".repeat(64)
  private val node = "bn_" + "2".repeat(32)
  private val event = "bpe_" + "3".repeat(64)
  private val token = "T".repeat(43)
  private val target = "bot:$node:coder"
  private val destination = mapOf("kind" to "bot-confirm", "nodeId" to node, "botId" to "coder",
    "threadId" to "original", "confirmId" to "third")
  private fun record(id: String = event, key: String = token) = mapOf(
    "id" to id, "domain" to "bot", "kind" to "bot/confirm-request", "actionId" to "open",
    "token" to key, "loginKey" to login, "deviceId" to "phone", "bootSignature" to "boot",
    "processEpoch" to "previous", "expiresAt" to 500L, "eventDestination" to destination,
    "platformTag" to "cetus:event:${CetusPushPolicy.digest(login).take(16)}:$id")

  @Test fun coldTapRequiresFreshLoginAndReturnsOnlyNavigationCoordinates() {
    val taps = ApprovalTapInbox("current")
    taps.restore(record())
    assertFalse(taps.capture("x".repeat(43), "phone", "boot", 100))
    assertTrue(taps.capture(token, "phone", "boot", 100))
    assertFalse(taps.capture(token, "phone", "boot", 101))
    assertNull(taps.drain("phone", "boot", 101) { false })
    taps.login(login)
    val hint = taps.drain("phone", "boot", 102) { it == login }!!
    assertEquals("open-hint", hint["actionId"])
    assertEquals(destination, hint["eventDestination"])
    assertEquals(event, hint["id"])
    assertEquals(setOf("id", "eventId", "actionId", "expiresAt", "eventDestination"), hint.keys)
    taps.ack(listOf(hint["eventId"] as String))
    assertNull(taps.drain("phone", "boot", 103) { true })
  }

  @Test fun sameProcessAndOtherActionsNeverUseColdPath() {
    for (patch in listOf(mapOf("processEpoch" to "current"), mapOf("actionId" to "approve"),
      mapOf("platformTag" to "other"), mapOf("kind" to "bot/turn-ended"), mapOf("domain" to "dsh"),
      mapOf("eventDestination" to destination.minus("threadId")), mapOf("eventDestination" to destination.plus("confirmId" to "")))) {
      val taps = ApprovalTapInbox("current")
      taps.restore(record() + patch)
      assertFalse(taps.capture(token, "phone", "boot", 100))
    }
  }

  @Test fun registrationMayFinishBeforeOrAfterAggregateTap() {
    for (before in listOf(true, false)) {
      val taps = ApprovalTapInbox("current")
      taps.restore(record("agg:$event") + mapOf("kind" to "aggregate", "domain" to "aggregate"))
      taps.login(null)
      if (before) taps.login(login)
      assertTrue(taps.capture(token, "phone", "boot", 100))
      if (!before) {
        taps.login(null)
        assertNull(taps.drain("phone", "boot", 101) { false })
        taps.login(login)
      }
      assertEquals(event, taps.drain("phone", "boot", 102) { it == login }?.get("id"))
    }
  }

  @Test fun changeOfDeviceBootLoginExpiryAndLogoutDiscardPendingHint() {
    for (reason in listOf("device", "boot", "login", "expired", "logout")) {
      val taps = ApprovalTapInbox("current")
      taps.restore(record())
      assertTrue(taps.capture(token, "phone", "boot", 100))
      taps.login(if (reason == "login") "other" else login)
      if (reason == "logout") taps.login(null)
      assertNull(taps.drain(if (reason == "device") "other" else "phone", if (reason == "boot") "other" else "boot",
        if (reason == "expired") 500 else 200) { true })
    }
  }

  @Test fun cancelOnlyMatchingLoginTargetAndEventIncludingAggregate() {
    val taps = ApprovalTapInbox("current")
    val other = "bpe_" + "4".repeat(64)
    taps.restore(record())
    val otherToken = "U".repeat(43)
    taps.restore(record(other, otherToken))
    taps.login(login)
    assertTrue(taps.capture(token, "phone", "boot", 100))
    taps.cancel(login, "$target-x", event)
    taps.cancel("other", target, event)
    assertNotNull(taps.drain("phone", "boot", 110) { true })
    taps.cancel(login, target, event)
    assertNull(taps.drain("phone", "boot", 110) { true })
    assertTrue(taps.capture(otherToken, "phone", "boot", 110))
    assertEquals(listOf(record()["platformTag"], record("agg:$event")["platformTag"]), eventTags(login, event))
  }
}
