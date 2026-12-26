package dev.dshmobile.nativemod

/** Default-network identity and registration generation stay native; only known booleans leave. */
internal class NetworkStatusPolicy<K : Any> {
  private var generation = 0L
  private var running = false
  private var callbackObserved = false
  private var network: K? = null
  private var available: Boolean? = null
  private var blocked: Boolean? = null

  fun start(): Long {
    generation++
    running = true
    clear()
    return generation
  }
  fun stop() {
    running = false
    clear()
  }
  private fun clear() {
    callbackObserved = false
    network = null
    available = null
    blocked = null
  }
  private fun current(token: Long): Boolean = running && generation == token

  /** A synchronous activeNetwork read cannot overwrite a callback already delivered. */
  fun seed(token: Long, value: K?) {
    if (!current(token) || callbackObserved) return
    network = value
    available = value != null
    blocked = null
  }
  // A Wi-Fi to cellular handover can leave both availability booleans unchanged.
  fun onAvailable(token: Long, value: K): Boolean {
    if (!current(token)) return false
    callbackObserved = true
    if (network == value) return false
    blocked = null
    network = value
    available = true
    return true
  }
  fun onLost(token: Long, value: K): Boolean {
    if (!current(token) || network != value) return false
    callbackObserved = true
    network = null
    available = false
    blocked = null
    return true
  }
  fun onBlocked(token: Long, value: K, isBlocked: Boolean): Boolean {
    if (!current(token) || network != value || blocked == isBlocked) return false
    callbackObserved = true
    blocked = isBlocked
    return true
  }
  fun facts(): Map<String, Boolean> = buildMap {
    available?.let { put("networkAvailable", it) }
    blocked?.let { put("networkBlocked", it) }
  }
}
