/**
 * Pinned HTTPS + WebSocket transport for mobile/v2.
 *
 * Protocol basis: docs/shared/protocol.md §2.1 (pinned TLS, no plaintext fallback), §2.4 (text
 * frames only), §2.5 (application-level ping/pong; WS liveness is handled by the protocol
 * client) and §14.3 (frame limits are enforced by the protocol client, not here).
 *
 * Security invariants implemented here:
 *  - only `https://` and `wss://` URLs are accepted (no plaintext product path);
 *  - the peer certificate must match `expectedSpkiB64` during the TLS handshake, so a pin
 *    failure aborts before any HTTP body or WebSocket frame is sent;
 *  - socket events cross the JS bridge through the Expo module event emitter and every
 *    socket is removed from the registry exactly once on close/failure (no leak).
 */
package dev.dshmobile.nativemod

import java.io.IOException
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** Transport failure mapped to a stable JS error code by the Expo module wrapper. */
internal class PinnedTransportException(
  val code: String,
  message: String,
  val actualSpkiB64: String? = null,
  cause: Throwable? = null
) : Exception(message, cause)

internal class PinnedTransport(
  private val clients: PinnedClientCache,
  private val stopControlSocket: (Int) -> Unit,
  private val emitEvent: (Map<String, Any?>) -> Unit
) {
  private val sockets = ConcurrentHashMap<Int, WebSocket>()
  private val socketClients = ConcurrentHashMap<Int, PinnedWebSocketListener>()
  private val terminatedSocketIds = ConcurrentHashMap.newKeySet<Int>()
  private val calls = ConcurrentHashMap<Int, okhttp3.Call>()
  private val cancelledRequests = java.util.TreeSet<Int>()
  private val operationLock = Any()
  private var retiredRequestsThrough = 0
  @Volatile private var disposed = false

  fun cancelRequest(requestId: Int) {
    synchronized(operationLock) {
      cancelledRequests.add(requestId)
      // Keep early-cancel tombstones bounded, failing closed for older delayed requests.
      while (cancelledRequests.size > 512) retiredRequestsThrough = maxOf(retiredRequestsThrough, cancelledRequests.pollFirst()!!)
      calls[requestId]?.cancel()
    }
  }

  private fun checkRequest(requestId: Int, client: PinnedClient, operationIsCurrent: () -> Boolean) {
    val current = operationIsCurrent() && client.isCurrent()
    synchronized(operationLock) {
      if (disposed || requestId <= retiredRequestsThrough || cancelledRequests.contains(requestId) || !current)
        throw PinnedTransportException("ERR_REQUEST_CANCELLED", "请求已取消或网络连接已更新")
    }
  }

  /**
   * Pinned HTTPS request. Returns `{status, text, tls:{protocol, cipher, peerSpkiB64}}`;
   * JSON decoding is done on the JS side to keep `PinnedHttpResponse.json` semantics there.
   */
  fun request(
    url: String,
    expectedSpkiB64: String,
    method: String,
    headers: Map<String, String>,
    body: String?,
    requestId: Int,
    operationIsCurrent: () -> Boolean = { true }
  ): Map<String, Any?> {
    if (requestId <= 0) throw PinnedTransportException("ERR_INVALID_ARGUMENT", "requestId must be positive")
    validatePin(expectedSpkiB64)
    val httpUrl = url.trim().toHttpUrlOrNull()
      ?: throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid URL")
    if (!httpUrl.isHttps) {
      // docs/shared/protocol.md §2.1: the product path must never fall back to plaintext.
      throw PinnedTransportException(
        "ERR_URL_NOT_SECURE",
        "pinned transport requires an https:// URL, got scheme '${httpUrl.scheme}'"
      )
    }

    val normalizedMethod = method.trim().uppercase(Locale.US)
    if (normalizedMethod != "GET" && normalizedMethod != "POST") {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "unsupported HTTP method '$method'")
    }

    if (!operationIsCurrent()) throw PinnedTransportException("ERR_REQUEST_CANCELLED", "排队请求的网络操作已失效")
    val pinnedClient = clients.get(expectedSpkiB64, httpUrl.host)
    checkRequest(requestId, pinnedClient, operationIsCurrent)
    val requestBuilder = Request.Builder().url(httpUrl)
    if (normalizedMethod == "GET") {
      requestBuilder.get()
    } else {
      val contentType = headers
        .entries
        .firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }
        ?.value
        ?.let { runCatching { it.toMediaType() }.getOrNull() }
        ?: DEFAULT_CONTENT_TYPE.toMediaType()
      requestBuilder.post((body ?: "").toRequestBody(contentType))
    }
    headers.forEach { (name, value) ->
      if (isRestrictedHeader(name)) return@forEach
      requestBuilder.header(name, value)
    }
    val request = requestBuilder.build()

    val call = pinnedClient.httpClient.newCall(request)
    synchronized(operationLock) {
      if (disposed || requestId <= retiredRequestsThrough || cancelledRequests.contains(requestId)) call.cancel()
      calls[requestId] = call
    }
    try {
      checkRequest(requestId, pinnedClient, operationIsCurrent)
      call.execute().use { response ->
        // Redirects are disabled on the client (see PinnedTls): a 3xx therefore means
        // the peer asked us to go somewhere the pin does not cover, or to replay this
        // request as a GET (claim bodies would be lost). Fail instead of following.
        if (response.code in 300..399) {
          // The Location header is deliberately not echoed: it is peer-controlled.
          throw PinnedTransportException(
            "ERR_REDIRECT",
            "pinned HTTPS request was answered with HTTP " + response.code + "; redirects are never followed"
          )
        }
        val result = responseToMap(response, pinnedClient)
        checkRequest(requestId, pinnedClient, operationIsCurrent)
        return result
      }
    } catch (error: IOException) {
      checkRequest(requestId, pinnedClient, operationIsCurrent)
      throw toTransportException(error, pinnedClient)
    } catch (error: IllegalArgumentException) {
      // OkHttp validates URL/header values and throws IllegalArgumentException.
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", error.message ?: "invalid request", null, error)
    } finally {
      synchronized(operationLock) {
        calls.remove(requestId, call)
        cancelledRequests.remove(requestId)
      }
    }
  }

  /**
   * Starts a WebSocket whose TLS handshake must match [expectedSpkiB64].
   *
   * [socketId] is allocated by the JS adapter before this call, so socket events cannot race
   * a not-yet-returned promise. Lifecycle events are emitted as
   * `{socketId, event: "open"|"text"|"close"|"error", ...}`.
   */
  fun openSocket(url: String, expectedSpkiB64: String, socketId: Int, operationIsCurrent: () -> Boolean = { true }) {
    if (socketId <= 0) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "socketId must be positive")
    }
    validatePin(expectedSpkiB64)
    val trimmed = url.trim()
    if (!trimmed.startsWith("wss://", ignoreCase = true)) {
      // docs/shared/protocol.md §2.1: ws:// is for local test tooling only, never for the app.
      throw PinnedTransportException(
        "ERR_URL_NOT_SECURE",
        "pinned transport requires a wss:// URL"
      )
    }
    if (sockets.containsKey(socketId) || terminatedSocketIds.contains(socketId)) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "socketId $socketId is already in use")
    }

    if (disposed || !operationIsCurrent()) throw PinnedTransportException("ERR_SOCKET_CLOSED", "传输或排队的网络操作已结束")
    val request = Request.Builder().url(trimmed).build()
    val rawUri = try { java.net.URI(url) } catch (_: java.net.URISyntaxException) { null }
    if (rawUri == null || !isBusinessSocketPath(rawUri.rawPath) ||
      rawUri.rawPath != request.url.encodedPath || rawUri.rawUserInfo != null ||
      rawUri.rawQuery != null || rawUri.rawFragment != null) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "电脑业务 WebSocket 路径无效")
    }
    val pinnedClient = clients.get(expectedSpkiB64, request.url.host)
    if (!operationIsCurrent() || !pinnedClient.isCurrent()) throw PinnedTransportException("ERR_SOCKET_CLOSED", "网络连接已更新")
    val listener = PinnedWebSocketListener(socketId, pinnedClient, operationIsCurrent)
    socketClients[socketId] = listener
    // Store the handle before the asynchronous handshake so close()/send() can address it.
    val webSocket = pinnedClient.webSocketClient.newWebSocket(request, listener)
    sockets[socketId] = webSocket
    // The handshake can fail before newWebSocket() returns; do not keep a dead handle in that case.
    if (terminatedSocketIds.contains(socketId) || disposed || !operationIsCurrent() || !pinnedClient.isCurrent()) {
      sockets.remove(socketId)
      socketClients.remove(socketId)
      webSocket.cancel()
    }
  }

  private fun isBusinessSocketPath(path: String?): Boolean = path == "/mobile/v3" || path == "/bot/v1"

  /** JS can select only an existing socket. Never accept a host or address from a diagnostic request. */
  fun probeTailnetPath(socketId: Int, probe: (String, Int, () -> Boolean) -> Map<String, Any>?): Map<String, Any>? {
    val socket = sockets[socketId] ?: return null
    val listener = socketClients[socketId] ?: return null
    fun current() = !disposed && sockets[socketId] === socket && socketClients[socketId] === listener && listener.canProbe()
    val url = socket.request().url
    if (!current() || !isBusinessSocketPath(url.encodedPath)) return null
    return probe(url.host, url.port, ::current)?.takeIf { current() }
  }

  fun sendSocket(socketId: Int, text: String) {
    val webSocket = sockets[socketId]
      ?: throw PinnedTransportException("ERR_SOCKET_UNKNOWN", "unknown socketId $socketId")
    val accepted = try {
      webSocket.send(text)
    } catch (error: Throwable) {
      throw PinnedTransportException("ERR_SOCKET_SEND_FAILED", error.message ?: "websocket send failed", null, error)
    }
    if (!accepted) {
      // OkHttp returns false when the socket is closed/closing or its queue is full. The
      // protocol client must resync after reconnect (docs/shared/protocol.md §6.6), never drop silently.
      throw PinnedTransportException(
        "ERR_SOCKET_SEND_FAILED",
        "websocket send queue is full or the socket is closed"
      )
    }
  }

  fun closeSocket(socketId: Int, code: Int, reason: String) {
    stopControlSocket(socketId)
    val webSocket = sockets.remove(socketId)
    socketClients.remove(socketId)
    val firstClose = terminatedSocketIds.add(socketId)
    if (firstClose) emitSocketEvent(socketId, "close", "code" to code, "reason" to safeCloseReason(reason))
    if (webSocket == null) return // A tombstone also fences close-before-open.
    if (code == 1005 || code == 1006 || code == 1015 || code !in 1000..4999) {
      // Reserved/unsendable close codes or invalid values: abort the connection instead.
      webSocket.cancel()
      return
    }
    try {
      webSocket.close(code, safeCloseReason(reason))
    } catch (error: IllegalArgumentException) {
      webSocket.cancel()
    }
  }

  /**
   * The pin-keyed HTTP client, for streaming a large body (an APK update) to disk.
   *
   * Exposed so the updater reuses the SAME trust manager as every other request:
   * the download must ride the connection this app already pins, never a second
   * client with its own (or default) trust decisions.
   */
  internal fun httpClientFor(expectedSpkiB64: String): okhttp3.OkHttpClient = clients.get(expectedSpkiB64).httpClient

  /** Node changes retire its pools and control sockets without touching system/Gateway routes. */
  fun retireTailnet() {
    socketClients.entries.filter { it.value.pinnedClient.usesTailnet }.forEach { closeSocket(it.key, 1006, "network-retired") }
    clients.retireTailnet()
  }

  /** Cancels every live socket and request owned by this Expo module. */
  fun dispose() {
    disposed = true
    calls.values.forEach { it.cancel() }
    sockets.values.forEach { webSocket ->
      try {
        webSocket.cancel()
      } catch (ignored: Throwable) {
        // Best effort teardown only.
      }
    }
    sockets.clear()
    socketClients.clear()
    // Keep termination fences until this transport is collected; queued starts must not revive.
    clients.dispose()
  }

  private inner class PinnedWebSocketListener(
    private val socketId: Int,
    val pinnedClient: PinnedClient,
    private val operationIsCurrent: () -> Boolean
  ) : WebSocketListener() {
    @Volatile private var open = false
    fun canProbe() = open && pinnedClient.usesTailnet && operationIsCurrent() && pinnedClient.isCurrent()

    private fun canPublish(webSocket: WebSocket): Boolean {
      if (!disposed && !terminatedSocketIds.contains(socketId) && operationIsCurrent() && pinnedClient.isCurrent()) return true
      webSocket.cancel()
      closeSocket(socketId, 1006, "network-retired")
      return false
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
      if (!canPublish(webSocket)) return
      open = true
      emitSocketEvent(socketId, "open")
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      if (canPublish(webSocket)) emitSocketEvent(socketId, "text", "text" to text)
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
      if (!canPublish(webSocket)) return
      // docs/shared/protocol.md §2.4: binary frames are not part of mobile/v2.
      emitSocketEvent(
        socketId,
        "error",
        "errorCode" to "ERR_UNEXPECTED_BINARY_FRAME",
        "message" to "mobile/v2 does not accept binary frames"
      )
      webSocket.close(WS_CLOSE_UNSUPPORTED_DATA, "binary frames unsupported")
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      open = false
      stopControlSocket(socketId)
      // Complete the closing handshake; OkHttp then calls onClosed.
      try {
        webSocket.close(code, reason)
      } catch (error: IllegalArgumentException) {
        webSocket.close(WS_CLOSE_NORMAL, null)
      }
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
      if (!markTerminated()) return
      emitSocketEvent(socketId, "close", "code" to code, "reason" to reason)
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      if (!markTerminated()) return
      val mismatch = pinnedClient.consumePinMismatch() ?: findTlsPinMismatch(t)
      if (mismatch != null) {
        emitSocketEvent(
          socketId,
          "error",
          "errorCode" to "ERR_TLS_PIN_MISMATCH",
          "message" to (mismatch.message ?: "TLS SPKI pin mismatch"),
          "expectedSpkiB64" to mismatch.expectedSpkiB64,
          "actualSpkiB64" to mismatch.actualSpkiB64
        )
      } else {
        val httpStatus = response?.code
        val errorCode = when (httpStatus) {
          404 -> "ERR_BRIDGE_ENDPOINT_NOT_FOUND"
          503 -> "ERR_BRIDGE_UNAVAILABLE"
          null -> if (webSocket.request().url.encodedPath == "/bot/v1" &&
            (t is java.net.SocketException || t is java.net.SocketTimeoutException || t is java.net.UnknownHostException)) {
            "ERR_BOT_NETWORK"
          } else "ERR_TRANSPORT"
          else -> "ERR_TRANSPORT"
        }
        if (httpStatus != null) {
          // Only expose bounded hints from the pinned upgrade response, never arbitrary headers.
          val unavailable = response.takeIf { httpStatus == 503 }
          val retrySeconds = unavailable?.headers("Retry-After")?.singleOrNull()
            ?.takeIf { it.matches(Regex("[0-9]{1,3}")) }?.toInt()?.coerceIn(1, 300)
          emitSocketEvent(
            socketId,
            "error",
            "errorCode" to errorCode,
            "httpStatus" to httpStatus,
            "retryAfterMs" to retrySeconds?.times(1000),
            "authorityRefreshing" to (unavailable?.headers("X-Cetus-Error")?.singleOrNull() == "authority/refreshing"),
            "message" to (t.message ?: "websocket failure (HTTP $httpStatus)")
          )
        } else {
          emitSocketEvent(
            socketId,
            "error",
            "errorCode" to errorCode,
            "message" to (t.message ?: "websocket failure")
          )
        }
      }
      // Always emit a terminal close event (browser WebSocket semantics: error then close 1006)
      // so the JS adapter can release handlers deterministically.
      emitSocketEvent(socketId, "close", "code" to 1006, "reason" to "connection-failed")
    }

    private fun markTerminated(): Boolean {
      sockets.remove(socketId)
      socketClients.remove(socketId)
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

  private fun responseToMap(response: Response, client: PinnedClient): Map<String, Any?> {
    val handshake = response.handshake
    val peerCertificate = handshake?.peerCertificates?.firstOrNull()
    val peerSpkiB64 = try {
      peerCertificate?.publicKey?.encoded?.let { Base64Url.sha256Base64Url(it) }
        ?: client.verifiedPeerSpkiB64().orEmpty()
    } catch (error: Throwable) {
      ""
    }
    val tls = LinkedHashMap<String, Any?>()
    tls["protocol"] = handshake?.tlsVersion?.javaName ?: ""
    tls["cipher"] = handshake?.cipherSuite?.javaName ?: ""
    tls["peerSpkiB64"] = peerSpkiB64
    val result = LinkedHashMap<String, Any?>()
    result["status"] = response.code
    result["text"] = response.body?.string() ?: ""
    result["tls"] = tls
    return result
  }

  private fun toTransportException(error: IOException, pinnedClient: PinnedClient): PinnedTransportException {
    val mismatch = pinnedClient.consumePinMismatch() ?: findTlsPinMismatch(error)
    if (mismatch != null) {
      return PinnedTransportException(
        "ERR_TLS_PIN_MISMATCH",
        mismatch.message ?: "TLS SPKI pin mismatch",
        mismatch.actualSpkiB64,
        error
      )
    }
    return PinnedTransportException("ERR_TRANSPORT", error.message ?: "pinned HTTPS request failed", null, error)
  }

  private fun validatePin(expectedSpkiB64: String) {
    if (!PIN_PATTERN.matches(expectedSpkiB64)) {
      throw PinnedTransportException(
        "ERR_INVALID_ARGUMENT",
        "expectedSpkiB64 must be 43 base64url characters (sha256 of the TLS SPKI)"
      )
    }
  }

  private fun isRestrictedHeader(name: String): Boolean {
    return when {
      name.equals("Content-Type", ignoreCase = true) -> true // set through the request body
      name.equals("Host", ignoreCase = true) -> true
      name.equals("Content-Length", ignoreCase = true) -> true
      name.equals("Transfer-Encoding", ignoreCase = true) -> true
      name.equals("Connection", ignoreCase = true) -> true
      else -> false
    }
  }

  private fun safeCloseReason(reason: String): String {
    val bytes = reason.toByteArray(Charsets.UTF_8)
    if (bytes.size <= MAX_CLOSE_REASON_BYTES) return reason
    // WebSocket close reasons are limited to 123 UTF-8 bytes; trim code points to fit.
    var limit = reason.length
    while (limit > 0 && reason.substring(0, limit).toByteArray(Charsets.UTF_8).size > MAX_CLOSE_REASON_BYTES) {
      limit--
    }
    return reason.substring(0, limit)
  }

  private fun findTlsPinMismatch(throwable: Throwable?): TlsPinMismatchException? {
    var current: Throwable? = throwable
    var depth = 0
    while (current != null && depth < 8) {
      if (current is TlsPinMismatchException) return current
      current = current.cause
      depth++
    }
    return null
  }

  private companion object {
    val PIN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    const val DEFAULT_CONTENT_TYPE = "application/json; charset=utf-8"
    const val MAX_CLOSE_REASON_BYTES = 123
    const val WS_CLOSE_NORMAL = 1000
    const val WS_CLOSE_UNSUPPORTED_DATA = 1003
  }
}
