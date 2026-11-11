package dev.dshmobile.nativemod

/** Permission dialogs pause the Activity; only a real stop retires their user gesture. Main thread only. */
internal class SpeechPermissionGate(private val cancelPrepared: (String) -> Unit = {}) {
  private class Pending(val id: String, val complete: (String) -> Unit) { var result: String? = null }
  private var pending: Pending? = null
  private var prepared: String? = null
  private var foreground = false
  private var destroyed = false

  fun begin(id: String, complete: (String) -> Unit): Boolean {
    if (destroyed || !foreground || pending != null || prepared != null) { complete("cancelled"); return false }
    pending = Pending(id, complete)
    return true
  }

  fun settle(id: String, result: String) {
    val active = pending?.takeIf { it.id == id } ?: return
    active.result = result
    // Android may deliver permission results before onResume. Never authorize a start on pause.
    if (result != "granted" || foreground) finish(active, result)
  }

  fun setForeground(value: Boolean) {
    foreground = value && !destroyed
    if (foreground) pending?.let { active -> active.result?.let { finish(active, it) } }
  }

  // Keep ownership after resolving permission: JS may still be waiting for its AppState resume.
  fun consume(id: String): Boolean {
    if (prepared != id) return false
    prepared = null
    return true
  }
  fun cancel(id: String) {
    pending?.takeIf { it.id == id }?.let { finish(it, "cancelled") }
    if (prepared == id) { prepared = null; cancelPrepared(id) }
  }
  fun stopped() {
    foreground = false
    pending?.let { finish(it, "cancelled") }
    prepared?.let(::cancel)
  }
  fun destroy() { destroyed = true; stopped() }

  private fun finish(active: Pending, result: String) {
    if (pending !== active) return
    pending = null
    if (result == "granted") prepared = active.id
    active.complete(result)
  }
}
