package dev.dshmobile.nativemod

/** Pure policy shared with JVM tests. Unknown fields and free text fail closed at the native boundary. */
internal object DiagnosticExportPolicy {
  const val MAX_BYTES = 128 * 1024
  const val SCHEMA_VERSION = 2
  const val MAX_EVENTS = 200
  private const val MAX_SAFE = 9007199254740991L
  private const val MAX_ELAPSED = 365L * 24 * 60 * 60 * 1000
  private val phases = setOf("offline", "connecting", "authenticating", "recovering", "ready", "suspended", "revoked", "failed", "created", "waiting_permission", "authorized", "dispatched", "completed", "cancelled", "unknown", "running", "stopped", "waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user", "succeeded", "expired", "accepted", "waiting", "settled")
  private val statuses = setOf("available", "unavailable", "timeout", "error", "invalid")
  private val counts: (Any?) -> Boolean = { number(it, 1_000_000) }
  private val boolean: (Any?) -> Boolean = { it is Boolean }
  private fun enum(vararg values: String): (Any?) -> Boolean = { it is String && it in values }
  private fun number(value: Any?, max: Long = MAX_SAFE): Boolean {
    if (value !is Number) return false
    val numeric = value.toDouble()
    return numeric.isFinite() && numeric >= 0 && numeric <= max.toDouble() && numeric == value.toLong().toDouble()
  }
  private fun map(value: Any?): Map<*, *>? = value as? Map<*, *>
  private fun fields(value: Any?, rules: Map<String, (Any?) -> Boolean>, required: Set<String> = emptySet()): Boolean {
    val objectValue = map(value) ?: return false
    if (!objectValue.keys.containsAll(required)) return false
    return objectValue.all { (key, field) -> key is String && rules[key]?.invoke(field) == true }
  }
  fun validate(root: Map<String, Any?>): Boolean = fields(root, mapOf(
    "schemaVersion" to { it == SCHEMA_VERSION || it == SCHEMA_VERSION.toLong() },
    "elapsedMs" to { number(it, MAX_ELAPSED) },
    "droppedEvents" to { number(it) },
    "sources" to { fields(it, listOf("runtime", "system", "notifications", "control").associateWith { { value: Any? -> value in statuses } }, setOf("runtime", "system", "notifications", "control")) },
    "facts" to ::facts,
    "events" to { it is List<*> && it.size <= MAX_EVENTS && it.all(::event) },
  ), setOf("schemaVersion", "elapsedMs", "droppedEvents", "sources", "facts", "events"))
  private fun facts(value: Any?): Boolean = fields(value, mapOf(
    "app" to { fields(it, mapOf(
      "version" to { version -> version is String && Regex("[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}").matches(version) },
      "buildVersionCode" to { version -> number(version, 2_100_000_000) }, "platform" to enum("android"),
    )) },
    "connection" to { fields(it, mapOf(
      "phase" to { phase -> phase in phases }, "generation" to { generation -> number(generation) }, "pairedCount" to counts, "readyCount" to counts, "pendingCount" to counts,
      "transport" to enum("lan", "relay", "tailnet"), "fallbackReason" to enum("lan_timeout", "lan_failed", "relay_timeout", "relay_failed"),
      "connectDurationMs" to { number(it, 86_400_000) }, "roundTripMs" to { number(it, 86_400_000) },
    )) },
    "system" to { fields(it, mapOf(
      "apiLevel" to { api -> number(api, 1000) }, "buildVersionCode" to { version -> number(version, 2_100_000_000) },
      "manufacturer" to enum("xiaomi", "samsung", "google", "oppo", "vivo", "huawei", "honor", "oneplus", "motorola", "sony", "other"),
      "lowRamDevice" to boolean, "powerSaveMode" to boolean, "deviceLocked" to boolean, "backgroundRestricted" to boolean, "batteryOptimizationIgnored" to boolean,
      "networkAvailable" to boolean, "networkBlocked" to boolean,
    )) },
    "notifications" to { fields(it, mapOf(
      "supported" to boolean, "permissionGranted" to boolean, "backgroundRunning" to boolean, "backgroundRestricted" to boolean, "batteryOptimizationIgnored" to boolean,
      "enabledHostCount" to counts, "connectedHostCount" to counts, "suspendedHostCount" to counts, "enabledChannelCount" to counts, "disabledChannelCount" to counts,
    )) },
    "control" to { fields(it, mapOf(
      "supported" to boolean, "accessibilityEnabled" to boolean, "screenshotSupported" to boolean, "sourceCount" to counts, "taskCount" to counts,
      "activeTaskCount" to counts, "pendingRequestCount" to counts, "resourceCount" to counts, "operationCount" to counts,
    )) },
  ), setOf("app", "connection", "system", "notifications", "control"))
  private fun event(value: Any?): Boolean = fields(value, mapOf(
    "sequence" to { number(it) }, "elapsedMs" to { number(it, MAX_ELAPSED) },
    "category" to enum("connection", "rpc", "control", "notification", "lifecycle", "diagnostics"),
    "code" to enum("phase", "closed", "resync", "settled", "operation", "permission", "background", "start", "stop", "collect", "export", "network"),
    "scope" to enum("primary", "background", "local", "remote"),
    "stage" to enum("admission", "queued", "preparing", "dispatching", "awaiting-response", "verification", "complete", "foreground", "background"),
    "phase" to { it in phases },
    "resultCode" to enum("ok", "timeout", "cancelled", "queue_full", "not_ready", "closed", "invalid", "remote_error", "unavailable", "failed"),
    "dispatchState" to enum("not_started", "unknown"), "effect" to enum("executed", "not_started", "unknown"),
    "verification" to enum("passed", "failed", "not_checked"), "outcome" to enum("success", "failure"),
    "durationMs" to { number(it, 86_400_000) }, "queueCount" to counts, "inFlight" to counts, "count" to counts, "generation" to { number(it) },
    "transport" to enum("lan", "relay", "tailnet"), "fallbackReason" to enum("lan_timeout", "lan_failed", "relay_timeout", "relay_failed"),
    "connectDurationMs" to { number(it, 86_400_000) }, "roundTripMs" to { number(it, 86_400_000) },
  ), setOf("sequence", "elapsedMs", "category", "code"))
  /** Only the result of our own system picker is accepted by the caller of this policy. */
  fun safeDestination(scheme: String?, authority: String?, query: String?, fragment: String?): Boolean =
    scheme == "content" && !authority.isNullOrBlank() && !authority.contains('@') && query == null && fragment == null
}
