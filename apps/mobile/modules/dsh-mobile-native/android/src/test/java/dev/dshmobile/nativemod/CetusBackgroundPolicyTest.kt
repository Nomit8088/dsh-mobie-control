package dev.dshmobile.nativemod

import android.app.ApplicationExitInfo

object CetusBackgroundPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    val legacy = CetusBackgroundPolicy.summary(mapOf("hostNames" to listOf("Private laptop", "Private workstation")))
    check(legacy.configured == 2 && legacy.connected == null && legacy.text == "已启用 2 台")
    val summary = CetusBackgroundPolicy.summary(mapOf("configuredCount" to 3.0, "connectedCount" to 0, "hostNames" to listOf("Ignored")))
    check(summary.configured == 3 && summary.connected == 0 && summary.text == "已连接 0 / 3 台")
    check(CetusBackgroundPolicy.summary(emptyMap()).configured == 0)
    for (bad in listOf(-1, 1.5, Double.NaN, Double.POSITIVE_INFINITY, Int.MAX_VALUE.toLong() + 1, "1")) {
      check(runCatching { CetusBackgroundPolicy.summary(mapOf("configuredCount" to bad)) }.exceptionOrNull() is IllegalArgumentException)
    }
    check(runCatching {
      CetusBackgroundPolicy.summary(mapOf("configuredCount" to 1, "connectedCount" to 2))
    }.exceptionOrNull() is IllegalArgumentException)
    println("PASS numeric-only summaries and counter validation")

    for (userInitiated in listOf(false, true)) {
      check(CetusBackgroundPolicy.startBlock(false, false, false, userInitiated) == "notForeground")
      check(CetusBackgroundPolicy.startBlock(true, true, false, userInitiated) == "backgroundRestricted")
    }
    check(CetusBackgroundPolicy.startBlock(true, false, true, false) == "userStopped")
    check(CetusBackgroundPolicy.startBlock(false, false, true, true) == "userStopped")
    check(CetusBackgroundPolicy.startBlock(true, true, true, true) == "backgroundRestricted")
    check(CetusBackgroundPolicy.startBlock(true, false, true, true) == null)
    check(CetusBackgroundPolicy.startBlock(true, false, false, false) == null)
    check(CetusBackgroundPolicy.clearUserStop(true, true, true, false))
    check(!CetusBackgroundPolicy.clearUserStop(true, true, true, true))
    check(!CetusBackgroundPolicy.clearUserStop(false, true, true, false))
    check(!CetusBackgroundPolicy.clearUserStop(true, false, true, false))
    check(!CetusBackgroundPolicy.clearUserStop(true, true, false, false))
    println("PASS foreground requirement, Android restrictions, and explicit resume")

    val zeroReady = CetusBackgroundPolicy.Summary(configured = 2, connected = 0)
    check(CetusBackgroundPolicy.canRefreshSummary(false, true, false, zeroReady))
    check(!CetusBackgroundPolicy.canRefreshSummary(false, false, false, zeroReady))
    check(!CetusBackgroundPolicy.canRefreshSummary(false, true, true, zeroReady))
    check(!CetusBackgroundPolicy.canRefreshSummary(false, true, false, zeroReady.copy(connected = 1)))
    check(CetusBackgroundPolicy.canRefreshSummary(true, false, true, zeroReady))
    println("PASS zero-ready summary requires the same verified login and no stale anchor")

    check(CetusBackgroundPolicy.hasUserStopEvidence(100L, 110L, ApplicationExitInfo.REASON_USER_REQUESTED))
    check(!CetusBackgroundPolicy.hasUserStopEvidence(100L, 90L, ApplicationExitInfo.REASON_USER_REQUESTED))
    check(!CetusBackgroundPolicy.hasUserStopEvidence(0, 110L, ApplicationExitInfo.REASON_USER_REQUESTED))
    check(!CetusBackgroundPolicy.hasUserStopEvidence(100L, 110L, ApplicationExitInfo.REASON_LOW_MEMORY))
    check(!CetusBackgroundPolicy.hasUserStopEvidence(100L, 110L, ApplicationExitInfo.REASON_CRASH))
    println("PASS matching user-stop evidence and distinction from unexpected Android exits")
  }
}
