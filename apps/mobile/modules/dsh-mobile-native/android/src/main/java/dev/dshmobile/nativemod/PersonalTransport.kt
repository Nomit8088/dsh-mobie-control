package dev.dshmobile.nativemod

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

internal class PersonalTransportFailure(val code: String) : Exception(code)

internal class PersonalTicket {
  val routeId = UUID.randomUUID().toString()
  val generation = generations.incrementAndGet()
  var socketId: Int? = null
    private set

  fun bind(route: String, expected: Long, id: Int) {
    if (id <= 0 || socketId != null || route != routeId || generation != expected) throw PersonalTransportFailure("ERR_PERSONAL_STALE")
    socketId = id
  }

  fun matches(id: Int, expected: Long) = socketId == id && generation == expected

  private companion object { val generations = AtomicLong() }
}

/** One single-use route and one WebSocket per active personal context. No shared clients or control handles. */
internal class PersonalTransport(private val context: Context, private val emit: (Map<String, Any>) -> Unit) {
  val profiles = PersonalProfiles(context)
  private val networks = context.getSystemService(ConnectivityManager::class.java)
  private val timer = Executors.newSingleThreadScheduledExecutor { Thread(it, "cetus-personal-timeout").apply { isDaemon = true } }
  private var active: Session? = null

  @Synchronized fun prepare(route: PersonalRoute, access: AccessOwner): Map<String, Any> {
    check(if (route.path == "pair") access.canPair() else access.canConnect("${route.path}:${route.keyRef}"))
    val selected = try { PersonalNetwork.select(networks, route.endpoint) } catch (_: Exception) { throw PersonalTransportFailure(NETWORK) }
    retire()
    val session = Session(route, selected, access)
    active = session
    try {
      networks.registerDefaultNetworkCallback(session.monitor)
      session.timeout = timer.schedule({
        synchronized(this) { session.finish("error", "errorCode" to NETWORK) }
      }, if (route.path == "pair") 120L else 30L, TimeUnit.SECONDS)
      session.checkCurrent()
      return mapOf("routeId" to session.ticket.routeId, "connectionGeneration" to session.ticket.generation)
    } catch (error: Exception) {
      session.finish()
      throw (error as? PersonalTransportFailure ?: PersonalTransportFailure(NETWORK))
    }
  }

  @Synchronized fun open(routeId: String, generation: Long, id: Int) {
    val session = active ?: throw PersonalTransportFailure(STALE)
    session.ticket.bind(routeId, generation, id)
    session.checkCurrent()
    try { session.open() } catch (_: Exception) {
      session.finish()
      throw PersonalTransportFailure(NETWORK)
    }
  }

  private fun connected(id: Int, generation: Long): Session {
    val session = active ?: throw PersonalTransportFailure(STALE)
    if (!session.ticket.matches(id, generation) || !session.opened) throw PersonalTransportFailure(STALE)
    session.checkCurrent()
    return session
  }

  @Synchronized fun send(id: Int, generation: Long, text: String) {
    val session = connected(id, generation)
    try {
      session.frames.checkText(text, outgoing = true)
      check(session.socket?.send(text) == true)
    } catch (_: Exception) {
      session.finish("error", "errorCode" to FRAME)
      throw PersonalTransportFailure(FRAME)
    }
  }

  @Synchronized fun confirm(id: Int, generation: Long, limit: Int) {
    val session = connected(id, generation)
    try {
      session.frames.confirm(limit)
      if (session.route.changeAddress) profiles.commitAddress(session.route)
      session.checkCurrent()
      session.timeout?.cancel(false)
      session.timeout = session.frames.validUntil?.let { end ->
        timer.schedule({ synchronized(this) { session.finish("error", "errorCode" to STALE) } },
          (end - System.currentTimeMillis()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
      }
    } catch (error: Exception) {
      session.finish()
      throw error
    }
  }

  @Synchronized fun saveRoute(ref: String, text: String, proof: String, routeId: String) {
    val session = checkNotNull(active)
    check(session.route.keyRef == ref)
    session.checkCurrent()
    profiles.saveRoute(ref, text, proof, routeId, session.frames.verifiedConnection())
  }

  @Synchronized fun alerts(ref: String, connectionId: String): PersonalAlerts {
    val session = checkNotNull(active)
    check(session.route.keyRef == ref && session.frames.verifiedConnection() == connectionId)
    session.checkCurrent()
    return session.alerts.value
  }

  @Synchronized fun exportTicket(ref: String, connectionId: String): PersonalTicket {
    val session = checkNotNull(active)
    check(session.route.path == "workbench" && session.route.keyRef == ref && session.frames.verifiedConnection() == connectionId)
    session.checkCurrent()
    return session.ticket
  }

  @Synchronized fun sign(ref: String, text: String): String {
    val session = checkNotNull(active)
    check(session.route.keyRef == ref && session.opened)
    session.checkCurrent()
    session.frames.checkChallenge(text)
    return profiles.sign(ref, text, session.frames.flow).also { session.checkCurrent() }
  }

  @Synchronized fun save(ref: String, raw: String) {
    val pairing = active?.takeIf { it.opened && it.route.keyRef == ref && it.route.path == "pair" }
    pairing?.checkCurrent()
    profiles.save(ref, raw, pairing?.route?.endpoint?.url("pair"))
  }

  @Synchronized fun close(id: Int, generation: Long) {
    active?.takeIf { it.ticket.matches(id, generation) }?.finish("close", "code" to 1000)
  }

  @Synchronized fun delete(ref: String) {
    active?.takeIf { it.route.keyRef == ref }?.finish("close", "code" to 1000)
    profiles.delete(ref)
  }

  @Synchronized fun retire() {
    active?.finish("error", "errorCode" to STALE)
  }

  @Synchronized fun dispose() {
    active?.finish()
    timer.shutdownNow()
  }

  private inner class Session(val route: PersonalRoute, private val selected: PersonalNetwork, private val owner: AccessOwner) : WebSocketListener() {
    val ticket = PersonalTicket()
    val frames = PersonalFrames(if (route.path == "pair") "pair" else "connect", route.path)
    val alerts = lazy {
      PersonalAlerts(context) { synchronized(this@PersonalTransport) { isCurrent() && owner.canConnect("${route.path}:${route.keyRef}") } }
    }
    private val trust = PinnedTrustManager(route.pin)
    private var client: OkHttpClient? = null
    var socket: WebSocket? = null
    var opened = false
    var timeout: ScheduledFuture<*>? = null

    val monitor = object : ConnectivityManager.NetworkCallback() {
      private fun changed(network: Network, lost: Boolean = false) = synchronized(this@PersonalTransport) {
        if (network != selected.network || lost || !owner.live()) finish("error", "errorCode" to STALE)
      }
      override fun onLost(network: Network) = changed(network, true)
      override fun onAvailable(network: Network) = changed(network)
      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) = changed(network,
        runCatching { PersonalNetwork.resolve(network, linkProperties, route.endpoint) }.getOrNull() != selected)
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = changed(network, !PersonalNetwork.permits(caps, route.endpoint.vpn))
      override fun onBlockedStatusChanged(network: Network, blocked: Boolean) = changed(network, blocked)
    }

    fun open() {
      val request = Request.Builder().url(route.endpoint.url(route.path)).build()
      val http = personalClient(route.endpoint, route.pin, selected.network.socketFactory, trust)
      client = http
      socket = http.newWebSocket(request, this)
    }

    fun checkCurrent() {
      if (!isCurrent()) throw PersonalTransportFailure(STALE)
    }

    private fun isCurrent(): Boolean {
      if (active !== this) return false
      if (owner.live() && !frames.expired() && runCatching { PersonalNetwork.select(networks, route.endpoint) }.getOrNull() == selected) return true
      finish("error", "errorCode" to STALE)
      return false
    }

    private fun publish(event: String, vararg details: Pair<String, Any>) {
      val socketId = ticket.socketId ?: return
      emit(mapOf("socketId" to socketId, "connectionGeneration" to ticket.generation, "event" to event, *details))
    }

    fun finish(event: String? = null, vararg details: Pair<String, Any>) {
      if (active !== this) return
      active = null
      if (alerts.isInitialized()) alerts.value.retire()
      timeout?.cancel(false)
      runCatching { networks.unregisterNetworkCallback(monitor) }
      socket?.cancel()
      client?.connectionPool?.evictAll()
      client?.dispatcher?.executorService?.shutdown()
      if (event != null) publish(event, *details)
    }

    override fun onOpen(webSocket: WebSocket, response: Response) = synchronized(this@PersonalTransport) {
      if (!isCurrent() || webSocket !== socket) webSocket.cancel()
      else if (trust.verifiedPeerSpkiB64 != route.pin || response.code != 101) finish("error", "errorCode" to PIN)
      else {
        opened = true
        publish("open")
      }
    }

    override fun onMessage(webSocket: WebSocket, text: String) = synchronized(this@PersonalTransport) {
      if (isCurrent() && opened && webSocket === socket) {
        try {
          val receipt = frames.checkText(text, outgoing = false)
          if (receipt == null) publish("text", "text" to text)
          else {
            profiles.revoke(route.keyRef, receipt, checkNotNull(trust.verifiedPeerSpkiB64))
            finish("error", "errorCode" to "auth/binding-revoked")
          }
        } catch (failure: PersonalTransportFailure) {
          finish("error", "errorCode" to failure.code)
        } catch (_: Exception) { finish("error", "errorCode" to FRAME) }
      }
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) = synchronized(this@PersonalTransport) {
      finish("error", "errorCode" to FRAME)
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = synchronized(this@PersonalTransport) {
      if (isCurrent()) finish("close", "code" to code)
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = synchronized(this@PersonalTransport) {
      val error = when {
        trust.consumeMismatch() != null -> PIN
        response != null -> "ERR_PERSONAL_UPGRADE"
        else -> NETWORK
      }
      finish("error", "errorCode" to error)
    }
  }

  private companion object {
    const val PIN = "ERR_TLS_PIN_MISMATCH"
    const val FRAME = "ERR_PERSONAL_FRAME"
    const val STALE = "ERR_PERSONAL_STALE"
    const val NETWORK = "ERR_PERSONAL_NETWORK"
  }
}
