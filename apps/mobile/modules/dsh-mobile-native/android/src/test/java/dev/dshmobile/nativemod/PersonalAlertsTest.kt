package dev.dshmobile.nativemod

import org.junit.Assert.*
import org.junit.Test

class PersonalAlertsTest {
  private val key = "A".repeat(43)

  @Test fun eventAndTapAreSingleUseAndScopedToOneOnlineSession() {
    val current = PersonalNotices()
    val other = PersonalNotices()
    assertFalse(current.show(key, "first", 100))
    current.enabled = true
    assertTrue(current.show(key, "first", 100))
    assertFalse(current.show(key, "again", 100))
    other.enabled = true
    assertTrue(other.show(key, "other", 100))
    assertFalse(other.take("first", 101))
    assertTrue(current.take("first", 101))
    assertFalse(current.take("first", 102))
    assertFalse(other.take("other", 120_100))
  }

  @Test fun expiredClosedClearedOrRetiredEventsCannotWakeOrReviveAnIdentity() {
    val ledger = PersonalNotices()
    ledger.enabled = true
    assertTrue(ledger.show(key, "old", 0))
    assertEquals("old", ledger.dismiss(key))
    assertFalse(ledger.take("old", 2))
    assertFalse(ledger.show(key, "replay", 300))
    assertTrue(ledger.show("B".repeat(43), "second", 100))
    assertEquals(listOf("second"), ledger.clear())
    assertFalse(ledger.take("second", 101))
    assertTrue(ledger.show("C".repeat(43), "third", 130))
    ledger.enabled = false
    assertFalse(ledger.take("third", 131))
    assertFalse(ledger.show("D".repeat(43), "later", 132))
    assertThrows(Exception::class.java) { ledger.dismiss("plain-text-body") }
  }
}
