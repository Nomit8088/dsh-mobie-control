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

    // CET-20 Stage 4: lightweight events mode, dual-mode summaries, and fence checks.
    val eventsConnected = CetusBackgroundPolicy.summary(mapOf("mode" to "events", "eventsEnabled" to true, "eventsConnected" to true))
    check(eventsConnected.configured == 0 && eventsConnected.eventsEnabled && eventsConnected.eventsConnected)
    check(eventsConnected.notificationTitle == "Cetus 实时消息" && eventsConnected.text == "实时消息已连接")
    check(CetusBackgroundPolicy.hasActiveWork(eventsConnected))

    val eventsReconnecting = CetusBackgroundPolicy.summary(mapOf("eventsEnabled" to true, "eventsConnected" to false))
    check(eventsReconnecting.text == "正在重连实时消息…")
    check(CetusBackgroundPolicy.hasActiveWork(eventsReconnecting))

    val dualConnected = CetusBackgroundPolicy.summary(mapOf("mode" to "both", "configuredCount" to 2, "connectedCount" to 2, "eventsEnabled" to true, "eventsConnected" to true))
    check(dualConnected.notificationTitle == "Cetus 实时消息")
    check(dualConnected.text == "实时消息 · 已连接 2 / 2 台电脑")

    val dualReconnecting = CetusBackgroundPolicy.summary(mapOf("configuredCount" to 2, "connectedCount" to 1, "eventsEnabled" to true, "eventsConnected" to false))
    check(dualReconnecting.text == "正在重连实时消息… · 已连接 1 / 2 台电脑")

    val legacyDsh = CetusBackgroundPolicy.summary(mapOf("configuredCount" to 2, "connectedCount" to 2))
    check(legacyDsh.notificationTitle == "Cetus 后台连接")
    check(legacyDsh.text == "已连接 2 / 2 台")
    check(!CetusBackgroundPolicy.hasActiveWork(CetusBackgroundPolicy.summary(emptyMap())))

    for (badMode in listOf("invalid", 123, true)) {
      check(runCatching { CetusBackgroundPolicy.summary(mapOf("mode" to badMode)) }.exceptionOrNull() is IllegalArgumentException)
    }
    check(runCatching { CetusBackgroundPolicy.summary(mapOf("eventsEnabled" to "yes")) }.exceptionOrNull() is IllegalArgumentException)
    check(runCatching { CetusBackgroundPolicy.summary(mapOf("eventsConnected" to 1)) }.exceptionOrNull() is IllegalArgumentException)

    // Pure events mode requires verified loginKey and valid loginEpoch (no DSH proof required).
    check(CetusBackgroundPolicy.canStartSession(dshValid = false, eventsValid = true, epochOk = true))
    check(!CetusBackgroundPolicy.canStartSession(dshValid = false, eventsValid = false, epochOk = true))
    check(!CetusBackgroundPolicy.canStartSession(dshValid = false, eventsValid = true, epochOk = false))
    check(!CetusBackgroundPolicy.canKeepSessionRunning(dshValid = false, eventsValid = true, epochOk = false))
    check(CetusBackgroundPolicy.canKeepSessionRunning(dshValid = true, eventsValid = false, epochOk = true))
    check(CetusBackgroundPolicy.canKeepSessionRunning(dshValid = false, eventsValid = true, epochOk = true))
    check(CetusBackgroundPolicy.canRefreshSummary(false, false, false, eventsConnected, eventsVerified = true))
    check(!CetusBackgroundPolicy.canRefreshSummary(false, false, false, eventsConnected, eventsVerified = false))
    println("PASS events-only mode, dual-mode summaries, invalid mode rejection, and login fence")
  }
}
