package dev.dshmobile.nativemod

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Process-wide iroh QUIC endpoint for Android.
 *
 * Unlike CetusTailnet, network transitions (Wi-Fi <-> 5G) notify Rust iroh via
 * `nativeNetworkChanged()` so QUIC Connection Migration smoothly re-binds UDP /
 * falls back to domestic relay WITHOUT tearing down active upper-layer streams.
 */
internal class CetusIroh private constructor(context: Context) {
  private val appContext = context.applicationContext
  private val lock = Any()
  private val stateDir = File(appContext.noBackupFilesDir, "cetus-iroh")
  private val connectivity = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private val listeners = CopyOnWriteArraySet<(Map<String, Any?>) -> Unit>()

  @Volatile private var endpointId: String? = null
  @Volatile private var relayUrl: String? = null
  private var callbackRegistered = false

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      if (endpointId != null) runCatching { CetusIrohNative.nativeNetworkChanged() }
    }
    override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
      if (endpointId != null) runCatching { CetusIrohNative.nativeNetworkChanged() }
    }
    override fun onLost(network: Network) {
      if (endpointId != null) runCatching { CetusIrohNative.nativeNetworkChanged() }
    }
  }

  private val nativeListener = object : IrohEventListener {
    override fun onIrohEvent(eventJson: String) {
      val parsed = runCatching { JSONObject(eventJson) }.getOrNull() ?: return
      val map = mutableMapOf<String, Any?>()
      val keys = parsed.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = parsed.opt(key)
        map[key] = when (value) {
          JSONObject.NULL -> null
          is JSONObject -> jsonObjectToMap(value)
          else -> value
        }
      }
      listeners.forEach { listener -> runCatching { listener(map) } }
    }
  }

  companion object {
    @Volatile private var instance: CetusIroh? = null
    fun get(context: Context): CetusIroh = instance ?: synchronized(this) {
      instance ?: CetusIroh(context.applicationContext).also { instance = it }
    }

    private fun jsonObjectToMap(obj: JSONObject): Map<String, Any?> {
      val out = linkedMapOf<String, Any?>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        val v = obj.opt(k)
        out[k] = if (v == JSONObject.NULL) null else v
      }
      return out
    }
  }

  fun addEventListener(listener: (Map<String, Any?>) -> Unit) {
    listeners.add(listener)
  }

  fun removeEventListener(listener: (Map<String, Any?>) -> Unit) {
    listeners.remove(listener)
  }

  fun currentEndpointId(): String? = endpointId

  fun start(relayUrl: String?): Map<String, Any?> = synchronized(lock) {
    val trimmedRelay = relayUrl?.trim()?.takeIf { it.isNotEmpty() }
    if (endpointId != null && this.relayUrl == trimmedRelay) {
      return@synchronized mapOf("endpointId" to endpointId, "relayUrl" to this.relayUrl)
    }
    CetusIrohNative.ensureLoaded()
    stateDir.mkdirs()
    val config = JSONObject().apply {
      put("stateDir", stateDir.absolutePath)
      if (trimmedRelay != null) put("relayUrl", trimmedRelay)
      put("keepaliveSecs", 15)
      put("idleTimeoutSecs", 300)
      put("connectTimeoutSecs", 10)
    }
    val id = CetusIrohNative.nativeStart(config.toString(), nativeListener)
    endpointId = id
    this.relayUrl = trimmedRelay
    if (!callbackRegistered) {
      runCatching {
        connectivity.registerDefaultNetworkCallback(networkCallback)
        callbackRegistered = true
      }
    }
    mapOf("endpointId" to id, "relayUrl" to trimmedRelay)
  }

  fun connect(
    remoteEndpointId: String,
    alpn: String,
    relayUrlOverride: String?,
    directAddrs: List<String>?,
  ): Map<String, Any?> {
    val id = endpointId
    if (id == null) {
      start(relayUrlOverride)
    }
    val directJson = directAddrs?.takeIf { it.isNotEmpty() }?.let { JSONArray(it).toString() }
    val raw = CetusIrohNative.nativeConnect(remoteEndpointId, alpn, relayUrlOverride, directJson)
    val obj = JSONObject(raw)
    return linkedMapOf<String, Any?>(
      "connId" to obj.getLong("connId").toDouble(),
      "remoteEndpointId" to obj.getString("remoteEndpointId"),
      "alpn" to obj.getString("alpn"),
      "tlsBinding" to obj.getString("tlsBinding"),
      "path" to obj.optJSONObject("path")?.let(::jsonObjectToMap),
    )
  }

  fun sendText(connId: Long, text: String) {
    CetusIrohNative.nativeSendText(connId, text)
  }

  fun closeConnection(connId: Long, code: Int, reason: String) {
    CetusIrohNative.nativeCloseConnection(connId, code, reason)
  }

  fun probePath(connId: Long): Map<String, Any?> {
    val raw = CetusIrohNative.nativeProbePath(connId)
    val obj = runCatching { JSONObject(raw) }.getOrDefault(JSONObject().put("path", "unknown"))
    return jsonObjectToMap(obj)
  }

  fun networkChanged() {
    if (endpointId != null) {
      runCatching { CetusIrohNative.nativeNetworkChanged() }
    }
  }

  fun stop() = synchronized(lock) {
    if (callbackRegistered) {
      runCatching { connectivity.unregisterNetworkCallback(networkCallback) }
      callbackRegistered = false
    }
    if (endpointId != null) {
      runCatching { CetusIrohNative.nativeStop() }
      endpointId = null
      relayUrl = null
    }
  }
}
