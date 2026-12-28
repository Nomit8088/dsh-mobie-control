package dev.dshmobile.nativemod

import org.junit.Assert.*
import org.junit.Test

class PersonalExportPickerTest {
  @Test fun lateResultsAndTimeoutsCannotResolveAnotherSelection() {
    val picker = PersonalPick<String>()
    val first = picker.begin("first")
    assertThrows(IllegalStateException::class.java) { picker.begin("overlap") }
    assertNull(picker.take(4712))
    assertEquals("first", picker.take())
    val second = picker.begin("second")
    assertNotEquals(first, second)
    assertNull(picker.take(first))
    assertEquals("second", picker.take(second))
    assertNull(picker.take(second))
    val restarted = PersonalPick<String>()
    val third = restarted.begin("after reload")
    assertNull(restarted.take(second))
    assertEquals("after reload", restarted.take(third))
  }
}
