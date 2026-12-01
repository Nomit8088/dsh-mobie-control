package dev.dshmobile.nativemod

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/**
 * Android native public-WSS client for `/bot/v1` (ADR-1 / ADR-6).
 *
 * Built directly on [createPlatformHttpsClient] (system CA + default SNI/hostname verifier,
 * `followRedirects(false)`, `followSslRedirects(false)`), bypassing Tailscale SOCKS and never
 * leaf-pinning ACME certificates. Every socket is bound to a [PlatformGeneration] validated
 * against [PlatformGenerationGate] so logout, account switch, revocation, `bumpConnection`,
 * or `cancelAll` closes all stale sockets immediately and drops late frames.
 *
 * Security boundary: this transport NEVER registers sockets with `DeviceControlRuntime`.
 */
internal class PublicWssTransport(
  private val gate: PlatformGenerationGate,
  private val emitEvent: (Map<String, Any?>) -> Unit,
) {
  private val client: OkHttpClient = createPlatformHttpsClient()
    .newBuilder()
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(0, TimeUnit.MILLISECONDS)
    .build()

  private data class SocketEntry(
    val webSocket: WebSocket,
    val generation: PlatformGeneration,
  )

  private val sockets = ConcurrentHashMap<Int, SocketEntry>()
  private val terminatedSocketIds = ConcurrentHashMap.newKeySet<Int>()
  @Volatile private var disposed = false

  fun openSocket(
    url: String,
    socketId: Int,
    generation: PlatformGeneration,
    headers: Map<String, String> = emptyMap(),
  ) {
    if (socketId <= 0) {
      throw PublicWssException(PublicWssException.INVALID_REQUEST, "socketId must be positive")
    }
    if (disposed || !gate.accepts(generation)) {
      throw PublicWssException(PublicWssException.GENERATION_STALE, "stale platform generation before public wss open")
    }
    val parsed = PublicWssPolicy.parseUrl(url, allowLoopback = false)
    PublicWssPolicy.validateHeaders(headers)

    if (sockets.containsKey(socketId) || terminatedSocketIds.contains(socketId)) {
      throw PublicWssException(PublicWssException.INVALID_REQUEST, "socketId $socketId is already in use")
    }

    val builder = Request.Builder().url(parsed.url)
    headers.forEach { (name, value) -> builder.header(name.lowercase(), value) }
    val request = builder.build()

    val listener = PublicWebSocketListener(socketId, generation)
    val webSocket = client.newWebSocket(request, listener)
    val entry = SocketEntry(webSocket, generation)
    sockets[socketId] = entry

    if (terminatedSocketIds.contains(socketId) || disposed || !gate.accepts(generation)) {
      sockets.remove(socketId, entry)
      webSocket.cancel()
    }
  }

  fun sendSocket(socketId: Int, text: String) {
    PublicWssPolicy.validateFrame(text)
    val entry = sockets[socketId]
      ?: throw PublicWssException(PublicWssException.NETWORK, "unknown public wss socketId $socketId")
    if (disposed || !gate.accepts(entry.generation)) {
      closeSocket(socketId, 1000, "generation-stale")
      throw PublicWssException(PublicWssException.GENERATION_STALE, "stale platform generation during public wss send")
    }
    val accepted = try {
      entry.webSocket.send(text)
    } catch (error: Throwable) {
      throw PublicWssException(PublicWssException.NETWORK, error.message ?: "public wss send failed")
    }
    if (!accepted) {
      throw PublicWssException(PublicWssException.NETWORK, "public wss send queue full or socket closed")
    }
  }

  fun closeSocket(socketId: Int, code: Int, reason: String) {
    val entry = sockets.remove(socketId)
    val firstClose = terminatedSocketIds.add(socketId)
    val safeReason = PublicWssPolicy.safeCloseReason(reason)
    if (firstClose) emitSocketEvent(socketId, "close", "code" to code, "reason" to safeReason)
    val webSocket = entry?.webSocket ?: return
    if (code == 1005 || code == 1006 || code == 1015 || code !in 1000..4999) {
      webSocket.cancel()
      return
    }
    try {
      webSocket.close(code, safeReason)
    } catch (_: IllegalArgumentException) {
      webSocket.cancel()
    }
  }

  /** Immediately closes any socket whose generation no longer matches [gate]. */
  fun enforceGeneration() {
    for ((socketId, entry) in sockets.entries.toList()) {
      if (!gate.accepts(entry.generation)) {
        closeSocket(socketId, 1000, "generation-stale")
      }
    }
  }

  /** Immediately closes every active public WSS socket (logout, switch, cancelAll). */
  fun closeAll(reason: String = "transport-cancelled") {
    for (socketId in sockets.keys.toList()) {
      closeSocket(socketId, 1000, reason)
    }
    client.dispatcher.cancelAll()
    client.connectionPool.evictAll()
  }

  fun dispose() {
    disposed = true
    closeAll("transport-disposed")
    client.dispatcher.executorService.shutdown()
  }

  private inner class PublicWebSocketListener(
    private val socketId: Int,
    private val generation: PlatformGeneration,
  ) : WebSocketListener() {
    private fun canPublish(webSocket: WebSocket): Boolean {
      if (!disposed && !terminatedSocketIds.contains(socketId) && gate.accepts(generation)) return true
      webSocket.cancel()
      closeSocket(socketId, 1000, "generation-stale")
      return false
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
      if (canPublish(webSocket)) emitSocketEvent(socketId, "open")
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      if (!canPublish(webSocket)) return
      try {
        PublicWssPolicy.validateFrame(text)
      } catch (error: PublicWssException) {
        emitSocketEvent(socketId, "error", "errorCode" to error.code, "message" to (error.message ?: "frame too large"))
        webSocket.close(1009, "frame too large")
        return
      }
      emitSocketEvent(socketId, "text", "text" to text)
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
      if (!canPublish(webSocket)) return
      emitSocketEvent(
        socketId,
        "error",
        "errorCode" to PublicWssException.UNEXPECTED_BINARY,
        "message" to "bot/v1 does not accept binary frames",
      )
      webSocket.close(1003, "binary frames unsupported")
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      try {
        webSocket.close(code, PublicWssPolicy.safeCloseReason(reason))
      } catch (_: IllegalArgumentException) {
        webSocket.close(1000, null)
      }
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
      if (!markTerminated()) return
      emitSocketEvent(socketId, "close", "code" to code, "reason" to reason)
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      if (!markTerminated()) return
      if (!gate.accepts(generation) || disposed) {
        emitSocketEvent(socketId, "close", "code" to 1000, "reason" to "generation-stale")
        return
      }
      val httpStatus = response?.code
      val errorCode = when {
        httpStatus != null && PublicWssPolicy.isRedirect(httpStatus) -> PublicWssException.REDIRECT
        httpStatus == 404 -> "ERR_BOT_ENDPOINT_NOT_FOUND"
        httpStatus == 503 -> "ERR_BOT_UNAVAILABLE"
        else -> PublicWssException.NETWORK
      }
      if (httpStatus != null) {
        emitSocketEvent(
          socketId,
          "error",
          "errorCode" to errorCode,
          "httpStatus" to httpStatus,
          "message" to (t.message ?: "public wss failure (HTTP $httpStatus)"),
        )
      } else {
        emitSocketEvent(
          socketId,
          "error",
          "errorCode" to errorCode,
          "message" to (t.message ?: "public wss failure"),
        )
      }
      emitSocketEvent(socketId, "close", "code" to 1006, "reason" to "connection-failed")
    }

    private fun markTerminated(): Boolean {
      sockets.remove(socketId)
      return terminatedSocketIds.add(socketId)
    }
  }

  private fun emitSocketEvent(socketId: Int, event: String, vararg payload: Pair<String, Any?>) {
    val body = LinkedHashMap<String, Any?>()
    body["socketId"] = socketId
    body["event"] = event
    payload.forEach { (key, value) -> body[key] = value }
    emitEvent(body)
  }
}
