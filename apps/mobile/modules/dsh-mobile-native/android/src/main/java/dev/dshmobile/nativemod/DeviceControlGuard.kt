package dev.dshmobile.nativemod

import java.time.Instant

internal class DeviceControlException(val code: String, message: String) : Exception(message)
internal fun controlFail(code: String, message: String): Nothing = throw DeviceControlException(code, message)
internal fun Map<String, Any?>.controlString(key: String): String = (this[key] as? String)
  ?.takeIf { it.isNotBlank() && it.length <= 128 } ?: controlFail("protocol/args-invalid", "$key is required")
internal fun Map<String, Any?>.controlLong(key: String): Long = (this[key] as? Number)?.toLong()
  ?.takeIf { it >= 0 } ?: controlFail("protocol/args-invalid", "$key must be nonnegative")
internal fun controlTime(value: Any?): Long = when (value) {
  is Number -> value.toLong()
  is String -> runCatching { Instant.parse(value).toEpochMilli() }.getOrElse { controlFail("protocol/args-invalid", "invalid deadline") }
  else -> controlFail("protocol/args-invalid", "deadline required")
}

/** Authoritative native snapshot. Only the trusted policy adapter installs these, never model input. */
internal class DeviceControlGuard(private val now: () -> Long = System::currentTimeMillis) {
  private val contexts = java.util.concurrent.ConcurrentHashMap<String, Map<String, Any?>>()
  private val retired = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  private val previousContexts = java.util.concurrent.ConcurrentHashMap<String, Map<String, Any?>>()
  private val invalidated = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  @Volatile private var paused = false
  @Volatile private var leaseTask: String? = null

  @Synchronized fun install(raw: Map<String, Any?>) {
    val context = raw.toMap()
    val task = context.controlString("taskId")
    if (task in retired) controlFail("device/cancelled", "task cannot be revived")
    context.controlString("sourceId"); context.controlString("ownerId"); context.controlLong("ownerEpoch")
    context.controlLong("generation"); context.controlLong("policyEpoch"); context.controlLong("settingsRevision")
    if (controlTime(context["deadlineAt"]) <= now()) controlFail("device/permission-expired", "task expired")
    if (context["confirmFinalSubmission"] !is Boolean) controlFail("protocol/args-invalid", "submission policy required")
    if (context["sourceKind"] !in listOf("local", "host")) controlFail("protocol/args-invalid", "sourceKind required")
    if (context["sourceKind"] == "host") context.controlString("connectionId")
    val previous = previousContexts[task]
    if (previous != null) {
      for (key in listOf("sourceId", "ownerId", "ownerEpoch", "connectionId")) {
        if (previous[key] != context[key]) controlFail("device/conflict", "task owner cannot change")
      }
      for (key in listOf("generation", "policyEpoch", "settingsRevision")) {
        if (context.controlLong(key) < previous.controlLong(key)) controlFail("device/conflict", "context version regressed")
      }
      if (task in invalidated && context.controlLong("generation") <= previous.controlLong("generation") &&
        ((context["leaseFence"] as? Number)?.toLong() ?: -1) <= ((previous["leaseFence"] as? Number)?.toLong() ?: -1))
        controlFail("device/conflict", "invalidated context requires a new generation or fence")
    }
    contexts[task] = context
    previousContexts[task] = context
    invalidated.remove(task)
  }

  @Synchronized fun check(supplied: Map<String, Any?>, ui: Boolean = false): Map<String, Any?> {
    if (paused) controlFail("device/permission-revoked", "model access paused")
    val task = supplied.controlString("taskId")
    if (task in retired || task in invalidated) controlFail("device/cancelled", "task context was stopped")
    val actual = contexts[task] ?: controlFail("device/cancelled", "task is not active")
    for (key in listOf("sourceId", "generation", "policyEpoch", "settingsRevision", "connectionId")) {
      val matches = if (key in listOf("generation", "policyEpoch", "settingsRevision"))
        supplied.controlLong(key) == actual.controlLong(key) else supplied[key] == actual[key]
      if (!matches) controlFail("device/permission-revoked", "stale $key")
    }
    if (controlTime(actual["deadlineAt"]) <= now()) { revokeTask(task); controlFail("device/permission-expired", "task expired") }
    if (ui) {
      if (supplied.controlLong("leaseFence") != actual.controlLong("leaseFence") ||
        controlTime(actual["leaseExpiresAt"]) <= now()) controlFail("device/control-busy", "UI lease expired")
      val other = leaseTask?.let { contexts[it] }
      if (other != null && other["taskId"] != task && runCatching { controlTime(other["leaseExpiresAt"]) > now() }.getOrDefault(false))
        controlFail("device/control-busy", "another task controls the UI")
      leaseTask = task
    }
    return actual
  }

  /** Serialize dispatch with context installation. Revocation must not wait on a blocked effect. */
  @Synchronized fun <T> dispatch(context: Map<String, Any?>, ui: Boolean = false, action: () -> T): T {
    check(context, ui)
    return action()
  }

  fun invalidateTask(taskId: String) { invalidated.add(taskId); contexts.remove(taskId); if (leaseTask == taskId) leaseTask = null }
  fun revokeTask(taskId: String) { retired.add(taskId); contexts.remove(taskId); invalidated.remove(taskId); if (leaseTask == taskId) leaseTask = null }
  // Include invalidated tasks. They have no live context but could otherwise resume with a newer fence.
  fun revokeSource(sourceId: String): List<String> = previousContexts.entries
    .filter { it.value["sourceId"] == sourceId }.map { it.key }.also { it.forEach(::revokeTask) }
  fun revokeConnection(connectionId: String) { previousContexts.values.filter { it["connectionId"] == connectionId }.map { it.controlString("taskId") }.forEach(::revokeTask) }
  fun revokeRemote() { previousContexts.values.filter { it["sourceKind"] == "host" }.map { it.controlString("taskId") }.forEach(::revokeTask) }
  fun pause(value: Boolean) { paused = value; if (value) leaseTask = null }
  fun clear(): List<String> = previousContexts.keys.toList().also { it.forEach(::revokeTask) }
}
