package dev.dshmobile.nativemod

/** Pure scheduler policy. Android posts ticks; no thread sleeps and no action is ever retried. */
internal class DeviceActionVerification(
  private val kind: String,
  private val now: () -> Long,
  private val lastEventAt: () -> Long,
  private val authorize: () -> Unit,
  private val schedule: (Long, () -> Unit) -> Unit,
  private val sample: () -> Sample,
  private val dispose: () -> Unit,
  private val complete: (Map<String, Any?>?, Throwable?) -> Unit,
  private val startedAt: Long = now(),
) {
  internal data class Sample(val observation: Map<String, Any?>? = null, val matches: Boolean? = null,
    val changed: Boolean? = null, val ready: Boolean = true)
  private var finished = false
  private var started = false
  private var mismatchEvent: Long? = null

  fun start() { if (!started) { started = true; tick() } }

  private fun tick() {
    if (finished) return
    try {
      // Check on every tick, before inspecting even a node and again before releasing the sample.
      authorize()
      val at = now()
      val elapsed = (at - startedAt).coerceAtLeast(0)
      val event = lastEventAt()
      val quietFor = (at - maxOf(startedAt, event)).coerceAtLeast(0)
      if (elapsed >= MAX_WAIT_MS) {
        // A cached mismatch is evidence only if no later UI event invalidated it. Never return cached nodes.
        val mismatch = kind == "text_readback" && mismatchEvent == event && quietFor >= QUIET_MS
        finish(result(if (mismatch) "failed" else "not_checked", if (mismatch) "text_mismatch" else "timeout", elapsed, mismatch), null)
        return
      }
      if (quietFor < QUIET_MS) {
        schedule(minOf(POLL_MS, QUIET_MS - quietFor, MAX_WAIT_MS - elapsed)) { tick() }
        return
      }
      val value = sample()
      authorize()
      // Accessibility reads are bounded in size but can still be slow on a ROM. Never release a late sample.
      if (now() - startedAt >= MAX_WAIT_MS) {
        finish(result("not_checked", "timeout", MAX_WAIT_MS, false), null)
        return
      }
      if (!value.ready || lastEventAt() != event || kind == "text_readback" && value.matches == false) {
        mismatchEvent = if (kind == "text_readback" && value.ready && value.matches == false) event else null
        schedule(minOf(POLL_MS, MAX_WAIT_MS - (now() - startedAt))) { tick() }
        return
      }
      val verification = when {
        kind == "ui_settled" -> "not_checked" // A quiet/changed UI never proves a business action succeeded.
        value.matches == true -> "passed"
        else -> "not_checked"
      }
      val reason = when {
        kind == "ui_settled" -> "ui_stable"
        kind == "text_readback" && value.matches == true -> "text_matches"
        kind == "target_foreground" && value.matches == true -> "target_foreground"
        else -> "target_unavailable"
      }
      finish(result(verification, reason, (now() - startedAt).coerceAtLeast(0), true, value), null)
    } catch (error: Throwable) { finish(null, error) }
  }

  private fun result(verification: String, reason: String, elapsed: Long, stable: Boolean, value: Sample? = null): Map<String, Any?> {
    val details = mutableMapOf<String, Any?>("kind" to kind, "reason" to reason,
      "waitedMs" to elapsed.coerceIn(0, MAX_WAIT_MS), "stable" to stable)
    value?.changed?.let { details["changed"] = it }
    return mutableMapOf<String, Any?>("dispatched" to true, "verification" to verification,
      "observeRequired" to true, "verificationDetails" to details).apply {
      value?.observation?.let { put("observation", it) }
    }
  }

  private fun finish(result: Map<String, Any?>?, error: Throwable?) {
    if (finished) return
    finished = true
    try { dispose() } finally { complete(result, error) }
  }

  companion object {
    const val QUIET_MS = 180L
    const val POLL_MS = 50L
    const val MAX_WAIT_MS = 1500L

    fun textMatches(actual: String?, expected: String): Boolean = actual == expected || actual == null && expected.isEmpty()

    /** Only a released, successful native result can contribute verification evidence. */
    fun verification(result: Map<String, Any?>?, failed: Boolean): String =
      if (!failed && result?.get("verification") in setOf("passed", "failed")) result!!["verification"] as String else "not_checked"
  }
}

/** Account serialized UTF-8 rows before allocating node IDs/handles, never by truncating JSON. */
internal class DeviceObservationBudget(maxBytes: Int, headerBytes: Int) {
  private var remaining = (maxBytes - headerBytes).coerceAtLeast(0)
  var exhausted = false
    private set

  fun accept(serializedRow: String): Boolean {
    if (exhausted) return false
    val bytes = serializedRow.toByteArray(Charsets.UTF_8).size + 1 // separator between rows
    if (bytes > remaining) { exhausted = true; return false }
    remaining -= bytes
    return true
  }
}
