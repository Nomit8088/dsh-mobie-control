package dev.dshmobile.nativemod

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build

/** Observes the connection runtime's lifetime without scheduling work or changing connectivity. */
internal class CetusNetworkStatus(context: Context, private val changed: () -> Unit) {
  private val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
  private val lock = Any()
  private val policy = NetworkStatusPolicy<Network>()
  private var callback: ConnectivityManager.NetworkCallback? = null

  fun start() = synchronized(lock) {
    if (callback != null || manager == null || Build.VERSION.SDK_INT < 24) return@synchronized
    val token = policy.start()
    val listener = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = update { policy.onAvailable(token, network) }
      override fun onLost(network: Network) = update { policy.onLost(token, network) }
      // Only Android 10+ supplies this per-UID fact. No callback means unknown, not false.
      override fun onBlockedStatusChanged(network: Network, blocked: Boolean) = update {
        if (Build.VERSION.SDK_INT >= 29) policy.onBlocked(token, network, blocked)
      }
    }
    try {
      manager.registerDefaultNetworkCallback(listener)
      callback = listener
    } catch (_: Exception) {
      policy.stop()
      return@synchronized
    }
    try { policy.seed(token, manager.activeNetwork) }
    catch (_: Exception) { /* Registered callbacks may still provide facts; unknown stays absent. */ }
  }

  fun facts(): Map<String, Boolean> = synchronized(lock) { policy.facts() }

  private fun update(applyChange: () -> Unit) {
    val notify = synchronized(lock) {
      val before = policy.facts()
      applyChange()
      before != policy.facts()
    }
    if (notify) changed()
  }

  fun stop() = synchronized(lock) {
    val listener = callback
    callback = null
    // Invalidate before unregistering so queued callbacks from this registration cannot publish.
    policy.stop()
    if (listener != null) {
      try { manager?.unregisterNetworkCallback(listener) }
      catch (_: Exception) { /* Already removed by the platform. */ }
    }
  }
}
