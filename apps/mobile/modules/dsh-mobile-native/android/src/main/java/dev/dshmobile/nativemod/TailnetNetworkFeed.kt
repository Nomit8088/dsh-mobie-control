package dev.dshmobile.nativemod

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import dev.cetus.tailnet.tailnet.Tailnet
import org.json.JSONArray
import org.json.JSONObject
import java.net.NetworkInterface

/** Process-owned Android facts for Go netmon. No VPN, binding, or socket protection. */
internal class TailnetNetworkFeed(
  context: Context,
  private val onNetworkChanged: (() -> Unit)? = null,
) : AutoCloseable {
  private val connectivity = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private val lock = Any()
  private var lease = 0L
  private var revision = 0L
  private var registered = false
  private var lastSnapshot: String? = null
  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      if (refresh(network)) onNetworkChanged?.let { runCatching { it() } }
    }
    override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
      if (refresh(network)) onNetworkChanged?.let { runCatching { it() } }
    }
    override fun onLost(network: Network) {
      val changed = synchronized(lock) {
        if (lease == 0L) return@synchronized false
        runCatching {
          if (connectivity.activeNetwork == network) {
            publishValueLocked(JSONObject().put("interfaces", JSONArray())
              .put("defaultInterface", "").put("gateway", "").toString())
          } else publishLocked()
        }.getOrDefault(false)
      }
      if (changed) onNetworkChanged?.let { runCatching { it() } }
    }
  }

  companion object {
    private val ownerLock = Any()
    private var owner: TailnetNetworkFeed? = null
    private val interfaceName = Regex("^[a-zA-Z0-9_.:-]{1,64}$")
  }

  /** Synchronous initial seed: invoke before Node.start(), including on restart. */
  fun start() = synchronized(ownerLock) {
    check(owner == null || owner === this) { "tailnet_network_feed_already_owned" }
    synchronized(lock) {
      if (lease != 0L) return@synchronized
      owner = this
      lease = Tailnet.beginNetworkFeed()
      revision = 0L
      lastSnapshot = null
      try {
        connectivity.registerDefaultNetworkCallback(callback)
        registered = true
        publishLocked()
      } catch (error: Throwable) {
        if (registered) runCatching { connectivity.unregisterNetworkCallback(callback) }
        registered = false
        Tailnet.endNetworkFeed(lease)
        lease = 0L
        owner = null
        throw IllegalStateException("tailnet_network_feed_unavailable")
      }
    }
  }

  private fun refresh(trigger: Network?): Boolean = synchronized(lock) {
    if (lease == 0L) return@synchronized false
    // A delayed old-network callback must not publish its LinkProperties. Query
    // the actual current default instead, preserving VPN/Clash system routing.
    if (trigger != null && connectivity.activeNetwork != trigger) return@synchronized false
    runCatching { publishLocked() }.getOrDefault(false)
  }

  private fun publishLocked(): Boolean {
    val network = connectivity.activeNetwork
    val properties = network?.let { connectivity.getLinkProperties(it) }
    val interfaces = JSONArray()
    val usedNames = mutableSetOf<String>()
    val usedIndices = mutableSetOf<Int>()
    fun add(properties: LinkProperties) {
      val name = properties.interfaceName?.takeIf { interfaceName.matches(it) } ?: return
      if (name in usedNames || interfaces.length() >= 16) return
      // Java's Android API is allowed even when Go's netlink enumeration is not.
      // LinkProperties remains authoritative if the Java lookup is denied.
      val javaInterface = runCatching { NetworkInterface.getByName(name) }.getOrNull()
      val reported = runCatching { javaInterface?.index }.getOrNull()?.takeIf { it > 0 && it !in usedIndices }
      val index = reported ?: (1..32).first { it !in usedIndices }
      usedNames.add(name)
      usedIndices.add(index)
      val addresses = JSONArray()
      properties.linkAddresses.take(64).forEach { link ->
        val host = link.address.hostAddress?.substringBefore('%') ?: return@forEach
        if (!link.address.isAnyLocalAddress && !link.address.isMulticastAddress) addresses.put("$host/${link.prefixLength}")
      }
      interfaces.put(JSONObject().put("name", name).put("index", index)
        .put("mtu", properties.mtu.takeIf { it in 1..1048576 } ?: 1500)
        .put("up", true)
        .put("loopback", runCatching { javaInterface?.isLoopback ?: false }.getOrDefault(false))
        .put("pointToPoint", runCatching { javaInterface?.isPointToPoint ?: false }.getOrDefault(false))
        .put("multicast", runCatching { javaInterface?.supportsMulticast() ?: true }.getOrDefault(true))
        .put("addresses", addresses))
    }
    // stackedLinks is a hidden Android API. Use only the public active-default
    // LinkProperties; do not reflect into hidden APIs or enumerate netlink.
    if (properties != null) add(properties)
    // If the default changed during collection, discard rather than publishing
    // an internally inconsistent old interface/default pair.
    if (connectivity.activeNetwork != network) return false
    val defaultName = properties?.interfaceName?.takeIf { it in usedNames } ?: ""
    val gateway = if (defaultName.isEmpty()) "" else properties?.routes
      ?.firstOrNull { it.isDefaultRoute && it.gateway != null && !it.gateway!!.isAnyLocalAddress }
      ?.gateway?.hostAddress?.substringBefore('%') ?: ""
    val value = JSONObject().put("interfaces", interfaces).put("defaultInterface", defaultName)
      .put("gateway", gateway).toString()
    return publishValueLocked(value)
  }

  private fun publishValueLocked(value: String): Boolean {
    if (value == lastSnapshot) return false
    Tailnet.updateNetworkJSON(lease, ++revision, value)
    lastSnapshot = value
    return true
  }

  override fun close() = synchronized(ownerLock) {
    synchronized(lock) {
      if (lease != 0L) Tailnet.endNetworkFeed(lease)
      lease = 0L
      lastSnapshot = null
      if (registered) runCatching { connectivity.unregisterNetworkCallback(callback) }
      registered = false
      if (owner === this) owner = null
    }
  }
}
