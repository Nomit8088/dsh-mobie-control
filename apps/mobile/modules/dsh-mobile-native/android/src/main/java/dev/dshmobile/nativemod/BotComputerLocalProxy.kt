package dev.dshmobile.nativemod

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.webkit.CookieManager
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/**
 * Per-session loopback (`127.0.0.1:<ephemeralPort>`) offline viewer & WebSocket stream
 * bridge for Admin Mac Computer Control (`bot/v1/computer`).
 *
 * Mirrors [DevPreviewLocalProxy]'s security paradigm with strict binary-stream extensions:
 *  - Bound strictly to IPv4 loopback (`127.0.0.1`) on an OS-assigned ephemeral port.
 *  - Rejects non-loopback peers and any `Host` header other than `127.0.0.1:<localPort>`.
 *  - Single-use 256-bit bootstrap nonce exchanges for an `HttpOnly; SameSite=Strict`
 *    session cookie (`__cetus_bot_computer`).
 *  - Serves the offline Canvas viewer HTML directly with strict zero-egress CSP.
 *  - Bridges `/stream` WebSocket upgrades over [PinnedClientCache] (Tailscale SOCKS5 +
 *    SPKI pinning) to `wss://<tailnet-host>:<port>/computer/v1/stream`.
 *  - CRITICAL SECURITY INVARIANT: The one-time `ticket` and SPKI stay strictly inside
 *    native Kotlin. Immediately on upstream `onOpen`, native sends the first text frame
 *    `{"t":"auth","sessionId":"...","ticket":"..."}` and clears `ticket` from memory;
 *    WebView JS never sees `ticket` or SPKI.
 *  - Upstream close codes (especially `4008` revocation, `4003` auth rejection, `4001`
 *    handshake failure) are forwarded intact via RFC 6455 Close frames to WebView JS.
 *  - Fenced by `operationIsCurrent()` (combining Tailnet intent fence + [PlatformGenerationGate]).
 *  - NEVER registers any connection with [DeviceControlRuntime].
 */
internal class BotComputerLocalProxy(
  private val clients: PinnedClientCache,
) {
  private val random = SecureRandom()
  private val sessions = ConcurrentHashMap<String, StreamProxySession>()
  private val snapshots = ConcurrentHashMap<String, SnapshotStreamSession>()
  private val workers: ExecutorService = Executors.newCachedThreadPool { task ->
    Thread(task, "cetus-bot-computer-proxy").apply { isDaemon = true }
  }
  @Volatile private var disposed = false

  fun start(
    tailnetUrl: String,
    expectedSpkiB64: String,
    sessionId: String,
    ticket: String,
    viewerHtml: String?,
    operationIsCurrent: () -> Boolean,
  ): Map<String, Any> {
    if (disposed) {
      throw BotComputerStreamException(BotComputerStreamException.PROXY_CLOSED, "电脑屏幕流代理已停止")
    }
    val parsed = BotComputerStreamPolicy.parseStreamUrl(tailnetUrl)
    val validPin = BotComputerStreamPolicy.validateSpkiPin(expectedSpkiB64)
    val validSessionId = BotComputerStreamPolicy.validateSessionId(sessionId)
    val validTicket = BotComputerStreamPolicy.validateTicket(ticket)
    val htmlContent = if (viewerHtml.isNullOrBlank()) {
      FALLBACK_VIEWER_HTML
    } else {
      BotComputerStreamPolicy.validateViewerHtml(viewerHtml)
    }

    if (!operationIsCurrent()) {
      throw BotComputerStreamException(BotComputerStreamException.STALE_GENERATION, "会话或网络代次已更新")
    }

    // Fail fast if Tailnet route is not currently ready before binding a loopback port.
    val initialClient = clients.get(validPin, parsed.host)
    if (!initialClient.isCurrent() || !operationIsCurrent()) {
      throw BotComputerStreamException(BotComputerStreamException.STALE_GENERATION, "网络连接已更新")
    }

    val listener = ServerSocket()
    try {
      listener.reuseAddress = false
      listener.bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0), 16)
    } catch (error: Throwable) {
      closeQuietly(listener)
      throw BotComputerStreamException(BotComputerStreamException.TRANSPORT, "无法启动本机电脑流桥接服务")
    }

    val localSessionId = "bc_" + UUID.randomUUID().toString().replace("-", "")
    val bootstrapNonce = randomSecret()
    val localCookie = randomSecret()
    val session = StreamProxySession(
      id = localSessionId,
      server = listener,
      localPort = listener.localPort,
      tailnetUrl = parsed.url,
      targetHost = parsed.host,
      expectedSpkiB64 = validPin,
      streamSessionId = validSessionId,
      ticketRef = AtomicReference(validTicket),
      viewerHtmlBytes = htmlContent.toByteArray(Charsets.UTF_8),
      bootstrapNonce = bootstrapNonce.toByteArray(Charsets.US_ASCII),
      localCookie = localCookie.toByteArray(Charsets.US_ASCII),
      localCookieText = localCookie,
      operationIsCurrent = operationIsCurrent,
    )
    sessions[localSessionId] = session
    workers.execute { acceptLoop(session) }

    val localOrigin = "http://127.0.0.1:${listener.localPort}"
    val bootstrapUrl = "$localOrigin${BotComputerStreamPolicy.AUTH_PATH}?nonce=$bootstrapNonce"
    return mapOf(
      "localSessionId" to localSessionId,
      "localOrigin" to localOrigin,
      "bootstrapUrl" to bootstrapUrl,
      "port" to listener.localPort,
    )
  }

  fun stop(localSessionId: String): Boolean {
    val snapshot = snapshots.remove(localSessionId)
    if (snapshot != null) {
      snapshot.close(closeCode = 1000, closeReason = "client-stopped")
      return true
    }
    val session = sessions.remove(localSessionId) ?: return false
    session.close(closeCode = 1000, closeReason = "client-stopped")
    clearWebViewCookiesBestEffort()
    return true
  }

  /**
   * Starts a headless low-FPS (1 FPS, <=480px JPEG) inline thumbnail stream for BotChatScreen.
   *
   * Enforces the exact same Tailnet URL, SPKI pin, single-use native ticket handshake,
   * and generation fence as [start], while avoiding WebView embedding inside FlatList.
   * Only the single latest downscaled frame is kept in volatile memory and wiped on close.
   */
  fun startSnapshot(
    tailnetUrl: String,
    expectedSpkiB64: String,
    sessionId: String,
    ticket: String,
    operationIsCurrent: () -> Boolean,
  ): Map<String, Any> {
    if (disposed) {
      throw BotComputerStreamException(BotComputerStreamException.PROXY_CLOSED, "电脑屏幕缩略流已停止")
    }
    val parsed = BotComputerStreamPolicy.parseStreamUrl(tailnetUrl)
    val validPin = BotComputerStreamPolicy.validateSpkiPin(expectedSpkiB64)
    val validSessionId = BotComputerStreamPolicy.validateSessionId(sessionId)
    val validTicket = BotComputerStreamPolicy.validateTicket(ticket)

    if (!operationIsCurrent()) {
      throw BotComputerStreamException(BotComputerStreamException.STALE_GENERATION, "会话或网络代次已更新")
    }

    val pinnedClient = clients.get(validPin, parsed.host)
    if (!pinnedClient.isCurrent() || !operationIsCurrent()) {
      throw BotComputerStreamException(BotComputerStreamException.STALE_GENERATION, "网络连接已更新")
    }

    // Only one active inline thumbnail session at a time; retire older snapshots first.
    val previousSnapshots = snapshots.values.toList()
    snapshots.clear()
    previousSnapshots.forEach { it.close(closeCode = 1000, closeReason = "replaced-by-new-snapshot") }

    val localSessionId = "bcs_" + UUID.randomUUID().toString().replace("-", "")
    val snapshot = SnapshotStreamSession(
      id = localSessionId,
      streamSessionId = validSessionId,
      ticketRef = AtomicReference(validTicket),
      operationIsCurrent = operationIsCurrent,
    )
    snapshots[localSessionId] = snapshot

    val request = Request.Builder().url(parsed.url).build()
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (snapshot.closed.get() || !snapshot.operationIsCurrent() || !pinnedClient.isCurrent()) {
          snapshot.close(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          snapshots.remove(localSessionId, snapshot)
          webSocket.close(1000, "session-retired")
          return
        }
        val oneTimeTicket = snapshot.ticketRef.getAndSet(null)
        if (oneTimeTicket == null) {
          snapshot.close(BotComputerStreamPolicy.CLOSE_CODE_AUTH_FAILED, "ticket-unavailable")
          snapshots.remove(localSessionId, snapshot)
          webSocket.close(1000, "ticket-unavailable")
          return
        }
        val ok = runCatching {
          webSocket.send(BotComputerStreamPolicy.buildUpstreamAuthFrame(snapshot.streamSessionId, oneTimeTicket))
        }.getOrDefault(false)
        if (!ok) {
          snapshot.close(BotComputerStreamPolicy.CLOSE_CODE_AUTH_FAILED, "auth-send-failed")
          snapshots.remove(localSessionId, snapshot)
          webSocket.cancel()
          return
        }
        // Request minimal 1 FPS stream for inline chat thumbnail preview.
        runCatching { webSocket.send(BotComputerStreamPolicy.buildModeFpsFrame(1)) }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        if (snapshot.closed.get() || !snapshot.operationIsCurrent() || !pinnedClient.isCurrent()) {
          snapshot.close(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          snapshots.remove(localSessionId, snapshot)
          webSocket.close(1000, "session-retired")
          return
        }
        val nowMs = System.currentTimeMillis()
        if (snapshot.latestFrame.get() != null && nowMs - snapshot.lastDecodeAtMs < BotComputerStreamPolicy.SNAPSHOT_MIN_INTERVAL_MS) {
          return
        }
        val packet = bytes.toByteArray()
        val header = BotComputerStreamPolicy.parseVideoFrameHeader(packet) ?: return
        snapshot.lastDecodeAtMs = nowMs
        workers.execute {
          if (snapshot.closed.get() || !snapshot.operationIsCurrent()) return@execute
          val encoded = downscaleJpegToBase64(packet, header.jpegOffset, header.jpegLength) ?: return@execute
          if (!snapshot.closed.get() && snapshot.operationIsCurrent()) {
            snapshot.latestFrame.set(
              SnapshotFrame(
                seq = header.seq,
                width = header.width,
                height = header.height,
                timestampMs = header.timestampMs,
                jpegBase64 = encoded,
              )
            )
          }
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        val wireCode = BotComputerStreamPolicy.sanitizeWireCloseCode(code)
        val wireReason = BotComputerStreamPolicy.safeCloseReason(reason)
        snapshot.close(wireCode, wireReason)
        runCatching { webSocket.close(wireCode, wireReason) }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val wireCode = BotComputerStreamPolicy.sanitizeWireCloseCode(code)
        val wireReason = BotComputerStreamPolicy.safeCloseReason(reason)
        snapshot.close(wireCode, wireReason)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        val pinMismatch = pinnedClient.consumePinMismatch()
        val code = when {
          pinMismatch != null -> BotComputerStreamPolicy.CLOSE_CODE_AUTH_REJECTED
          !snapshot.operationIsCurrent() -> BotComputerStreamPolicy.CLOSE_CODE_REVOKED
          else -> 1011
        }
        val reason = when {
          pinMismatch != null -> "tls-pin-mismatch"
          !snapshot.operationIsCurrent() -> "session-retired"
          else -> BotComputerStreamPolicy.safeCloseReason(t.message ?: "snapshot-failed")
        }
        snapshot.close(code, reason)
      }
    }

    val upstream = pinnedClient.webSocketClient.newWebSocket(request, listener)
    snapshot.activeUpstream.set(upstream)
    return mapOf("localSessionId" to localSessionId)
  }

  fun pollSnapshot(localSessionId: String, afterSeq: Long): Map<String, Any?> {
    val snapshot = snapshots[localSessionId] ?: return mapOf(
      "status" to "closed",
      "seq" to 0L,
      "closeCode" to 1000,
      "closeReason" to "not-found",
    )
    if (!snapshot.operationIsCurrent()) {
      snapshots.remove(localSessionId, snapshot)
      snapshot.close(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "generation-stale")
    }
    if (snapshot.closed.get()) {
      snapshots.remove(localSessionId, snapshot)
      return mapOf(
        "status" to "closed",
        "seq" to 0L,
        "closeCode" to snapshot.closeCode,
        "closeReason" to snapshot.closeReason,
      )
    }
    val frame = snapshot.latestFrame.get()
      ?: return mapOf("status" to "connecting", "seq" to 0L)
    if (frame.seq <= afterSeq) {
      return mapOf(
        "status" to "ready",
        "seq" to frame.seq,
        "width" to frame.width,
        "height" to frame.height,
        "timestampMs" to frame.timestampMs,
        "unchanged" to true,
      )
    }
    return mapOf(
      "status" to "ready",
      "seq" to frame.seq,
      "width" to frame.width,
      "height" to frame.height,
      "timestampMs" to frame.timestampMs,
      "unchanged" to false,
      "jpegBase64" to frame.jpegBase64,
    )
  }

  fun stopAll(closeCode: Int = BotComputerStreamPolicy.CLOSE_CODE_REVOKED, closeReason: String = "session-stopped") {
    val all = sessions.values.toList()
    sessions.clear()
    all.forEach { it.close(closeCode = closeCode, closeReason = closeReason) }
    val allSnapshots = snapshots.values.toList()
    snapshots.clear()
    allSnapshots.forEach { it.close(closeCode = closeCode, closeReason = closeReason) }
    if (all.isNotEmpty()) clearWebViewCookiesBestEffort()
  }

  /** Immediately tears down any proxy or snapshot session whose generation or Tailnet fence became stale. */
  fun enforceGeneration() {
    var closedAny = false
    for (session in sessions.values.toList()) {
      if (!session.operationIsCurrent()) {
        if (sessions.remove(session.id, session)) {
          session.close(closeCode = BotComputerStreamPolicy.CLOSE_CODE_REVOKED, closeReason = "generation-stale")
          closedAny = true
        }
      }
    }
    for (snapshot in snapshots.values.toList()) {
      if (!snapshot.operationIsCurrent()) {
        if (snapshots.remove(snapshot.id, snapshot)) {
          snapshot.close(closeCode = BotComputerStreamPolicy.CLOSE_CODE_REVOKED, closeReason = "generation-stale")
        }
      }
    }
    if (closedAny) clearWebViewCookiesBestEffort()
  }

  fun dispose() {
    disposed = true
    stopAll(closeCode = 1001, closeReason = "proxy-disposed")
    workers.shutdownNow()
  }

  private fun clearWebViewCookiesBestEffort() {
    runCatching {
      CookieManager.getInstance().removeSessionCookies(null)
    }
  }

  private fun acceptLoop(session: StreamProxySession) {
    while (!session.closed.get() && !disposed) {
      val client = try {
        session.server.accept()
      } catch (_: IOException) {
        break
      }
      if (session.closed.get() || disposed || !session.operationIsCurrent()) {
        closeQuietly(client)
        session.close(closeCode = BotComputerStreamPolicy.CLOSE_CODE_REVOKED, closeReason = "session-retired")
        sessions.remove(session.id, session)
        break
      }
      if (!client.inetAddress.isLoopbackAddress) {
        closeQuietly(client)
        continue
      }
      session.activeSockets.add(client)
      workers.execute {
        try {
          handleClient(session, client)
        } catch (_: Throwable) {
          // Per-connection failure is isolated to this socket.
        } finally {
          session.activeSockets.remove(client)
          closeQuietly(client)
        }
      }
    }
  }

  private fun handleClient(session: StreamProxySession, client: Socket) {
    client.soTimeout = LOCAL_READ_TIMEOUT_MS
    val input = BufferedInputStream(client.getInputStream(), 8192)
    val output = client.getOutputStream()

    val parsed = readHttpRequestHead(input) ?: run {
      writeSimpleError(output, 400, "Bad Request", "Malformed HTTP request")
      return
    }

    val hostHeader = parsed.headers.firstOrNull { it.first.equals("host", ignoreCase = true) }?.second
    if (!BotComputerStreamPolicy.isAllowedLocalHostHeader(hostHeader, session.localPort)) {
      writeSimpleError(output, 403, "Forbidden", "Invalid Host header")
      return
    }

    val qIdx = parsed.target.indexOf('?')
    val pathOnly = if (qIdx >= 0) parsed.target.substring(0, qIdx) else parsed.target
    val queryString = if (qIdx >= 0) parsed.target.substring(qIdx + 1) else ""

    if (!BotComputerStreamPolicy.isAllowedLocalPath(pathOnly)) {
      writeSimpleError(output, 404, "Not Found", "Not found")
      return
    }

    if (pathOnly == BotComputerStreamPolicy.AUTH_PATH) {
      handleBootstrapAuth(session, parsed.method, queryString, output)
      return
    }

    if (!BotComputerStreamPolicy.verifyLocalCookie(session.localCookie, parsed.headers)) {
      writeSimpleError(output, 403, "Forbidden", "Computer stream authentication required")
      return
    }

    if (session.closed.get() || !session.operationIsCurrent()) {
      writeSimpleError(output, 401, "Unauthorized", "Computer stream session retired")
      return
    }

    if (pathOnly == "/") {
      handleViewerPage(session, parsed.method, output)
      return
    }

    // pathOnly == BotComputerStreamPolicy.LOCAL_STREAM_PATH
    handleStreamWebSocket(session, parsed, client, input, output)
  }

  private fun handleBootstrapAuth(
    session: StreamProxySession,
    method: String,
    queryString: String,
    output: OutputStream,
  ) {
    if (method != "GET") {
      writeSimpleError(output, 405, "Method Not Allowed", "GET required")
      return
    }
    if (session.closed.get() || !session.operationIsCurrent()) {
      writeSimpleError(output, 401, "Unauthorized", "Computer stream session retired")
      return
    }
    val params = parseQueryParams(queryString)
    val nonce = params["nonce"] ?: ""
    val nonceMatches = BotComputerStreamPolicy.isSingleUseBootstrapMatch(session.bootstrapNonce, nonce)
    if (!nonceMatches || !session.bootstrapConsumed.compareAndSet(false, true)) {
      writeSimpleError(output, 403, "Forbidden", "Invalid or already used bootstrap token")
      return
    }
    session.bootstrapNonce.fill(0)
    val response = buildString {
      append("HTTP/1.1 302 Found\r\n")
      append("Location: /\r\n")
      append("Set-Cookie: ").append(BotComputerStreamPolicy.COOKIE_NAME).append("=").append(session.localCookieText)
        .append("; Path=/; HttpOnly; SameSite=Strict\r\n")
      append("Cache-Control: no-store\r\n")
      append("Content-Length: 0\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(response.toByteArray(Charsets.US_ASCII))
    output.flush()
  }

  private fun handleViewerPage(session: StreamProxySession, method: String, output: OutputStream) {
    if (method != "GET" && method != "HEAD") {
      writeSimpleError(output, 405, "Method Not Allowed", "GET required")
      return
    }
    val body = session.viewerHtmlBytes
    val csp = BotComputerStreamPolicy.buildContentSecurityPolicy(session.localPort)
    val headers = buildString {
      append("HTTP/1.1 200 OK\r\n")
      append("Content-Type: text/html; charset=utf-8\r\n")
      append("Content-Length: ").append(body.size).append("\r\n")
      append("Content-Security-Policy: ").append(csp).append("\r\n")
      append("Cache-Control: no-store\r\n")
      append("X-Content-Type-Options: nosniff\r\n")
      append("Referrer-Policy: no-referrer\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(headers.toByteArray(Charsets.US_ASCII))
    if (method == "GET") {
      output.write(body)
    }
    output.flush()
  }

  private fun handleStreamWebSocket(
    session: StreamProxySession,
    parsed: ParsedHttpHead,
    client: Socket,
    clientInput: BufferedInputStream,
    clientOutput: OutputStream,
  ) {
    val wsKey = BotComputerStreamPolicy.extractValidWebSocketKey(parsed.method, parsed.headers)
    if (wsKey == null) {
      writeSimpleError(clientOutput, 400, "Bad Request", "Invalid WebSocket upgrade request")
      return
    }
    if (!session.streamAttached.compareAndSet(false, true)) {
      writeSimpleError(clientOutput, 409, "Conflict", "Stream ticket already consumed")
      return
    }
    val oneTimeTicket = session.ticketRef.getAndSet(null)
    if (oneTimeTicket == null) {
      writeSimpleError(clientOutput, 403, "Forbidden", "Stream ticket unavailable")
      return
    }

    val pinnedClient = try {
      clients.get(session.expectedSpkiB64, session.targetHost)
    } catch (_: Throwable) {
      writeSimpleError(clientOutput, 502, "Bad Gateway", "Tailnet route unavailable")
      return
    }
    if (!pinnedClient.isCurrent() || !session.operationIsCurrent()) {
      writeSimpleError(clientOutput, 502, "Bad Gateway", "Network route retired")
      return
    }

    val acceptKey = computeWebSocketAccept(wsKey)
    val upgradeResponse = buildString {
      append("HTTP/1.1 101 Switching Protocols\r\n")
      append("Upgrade: websocket\r\n")
      append("Connection: Upgrade\r\n")
      append("Sec-WebSocket-Accept: ").append(acceptKey).append("\r\n\r\n")
    }
    clientOutput.write(upgradeResponse.toByteArray(Charsets.US_ASCII))
    clientOutput.flush()
    client.soTimeout = 0

    val bridge = LocalWebSocketBridge(client, clientOutput)
    session.activeBridge.set(bridge)

    val authSent = AtomicBoolean(false)
    val upstreamRef = AtomicReference<WebSocket?>(null)
    val upstreamRequest = Request.Builder().url(session.tailnetUrl).build()

    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (session.closed.get() || !session.operationIsCurrent() || !pinnedClient.isCurrent()) {
          bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          webSocket.close(1000, "session-retired")
          return
        }
        try {
          // CRITICAL: First frame on upstream WS is ALWAYS native auth; ticket never leaves Kotlin.
          val authFrame = BotComputerStreamPolicy.buildUpstreamAuthFrame(session.streamSessionId, oneTimeTicket)
          val ok = webSocket.send(authFrame)
          if (!ok) {
            bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_AUTH_FAILED, "auth-send-failed")
            webSocket.cancel()
            return
          }
          authSent.set(true)
        } catch (_: Throwable) {
          bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_AUTH_FAILED, "auth-error")
          webSocket.cancel()
        }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (session.closed.get() || !session.operationIsCurrent() || !pinnedClient.isCurrent()) {
          bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          webSocket.close(1000, "session-retired")
          return
        }
        val payload = text.toByteArray(Charsets.UTF_8)
        if (payload.size > BotComputerStreamPolicy.MAX_UPSTREAM_FRAME_BYTES) return
        if (!bridge.sendFrame(OPCODE_TEXT, payload)) {
          webSocket.close(1000, "local-closed")
        }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        if (session.closed.get() || !session.operationIsCurrent() || !pinnedClient.isCurrent()) {
          bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          webSocket.close(1000, "session-retired")
          return
        }
        if (bytes.size > BotComputerStreamPolicy.MAX_UPSTREAM_FRAME_BYTES) return
        if (!bridge.sendFrame(OPCODE_BINARY, bytes.toByteArray())) {
          webSocket.close(1000, "local-closed")
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        val wireCode = BotComputerStreamPolicy.sanitizeWireCloseCode(code)
        val wireReason = BotComputerStreamPolicy.safeCloseReason(reason)
        bridge.sendCloseAndShutdown(wireCode, wireReason)
        try {
          webSocket.close(wireCode, wireReason)
        } catch (_: Throwable) {
          webSocket.cancel()
        }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val wireCode = BotComputerStreamPolicy.sanitizeWireCloseCode(code)
        val wireReason = BotComputerStreamPolicy.safeCloseReason(reason)
        bridge.sendCloseAndShutdown(wireCode, wireReason)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        val pinMismatch = pinnedClient.consumePinMismatch()
        when {
          pinMismatch != null ->
            bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_AUTH_REJECTED, "tls-pin-mismatch")
          session.closed.get() || !session.operationIsCurrent() ->
            bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
          else ->
            bridge.sendCloseAndShutdown(1011, BotComputerStreamPolicy.safeCloseReason(t.message ?: "upstream-failed"))
        }
      }
    }

    val upstream = pinnedClient.webSocketClient.newWebSocket(upstreamRequest, listener)
    upstreamRef.set(upstream)
    session.activeUpstream.set(upstream)

    try {
      readLocalWebSocketLoop(session, pinnedClient, clientInput, bridge, authSent, upstream)
    } finally {
      session.activeBridge.compareAndSet(bridge, null)
      session.activeUpstream.compareAndSet(upstream, null)
      runCatching { upstream.close(1000, "local-closed") }
      bridge.shutdownQuietly()
    }
  }

  private fun readLocalWebSocketLoop(
    session: StreamProxySession,
    pinnedClient: PinnedClient,
    input: BufferedInputStream,
    bridge: LocalWebSocketBridge,
    authSent: AtomicBoolean,
    upstream: WebSocket,
  ) {
    var fragmentedBuffer: ByteArrayOutputStream? = null
    while (!session.closed.get() && !disposed) {
      val b0 = input.read()
      if (b0 < 0) break
      val b1 = input.read()
      if (b1 < 0) break

      if (!session.operationIsCurrent() || !pinnedClient.isCurrent()) {
        bridge.sendCloseAndShutdown(BotComputerStreamPolicy.CLOSE_CODE_REVOKED, "session-retired")
        upstream.close(1000, "session-retired")
        break
      }

      val fin = (b0 and 0x80) != 0
      val rsv = b0 and 0x70
      val opcode = b0 and 0x0F
      val masked = (b1 and 0x80) != 0
      var length = (b1 and 0x7F).toLong()

      // Per RFC 6455 §5.1, client-to-server frames MUST be masked and have RSV=0.
      if (!masked || rsv != 0) {
        bridge.sendCloseAndShutdown(1002, "protocol-error")
        upstream.close(1002, "protocol-error")
        break
      }

      if (length == 126L) {
        val hi = input.read()
        val lo = input.read()
        if (hi < 0 || lo < 0) break
        length = ((hi shl 8) or lo).toLong()
      } else if (length == 127L) {
        val ext = ByteArray(8)
        readFully(input, ext)
        length = 0L
        for (i in 0 until 8) {
          length = (length shl 8) or (ext[i].toLong() and 0xFFL)
        }
        if (length < 0) {
          bridge.sendCloseAndShutdown(1002, "invalid-length")
          break
        }
      }

      val isControl = (opcode and 0x08) != 0
      val maxAllowed = if (isControl) 125L else BotComputerStreamPolicy.MAX_CLIENT_TEXT_BYTES.toLong()
      if (length > maxAllowed || (isControl && !fin)) {
        bridge.sendCloseAndShutdown(1009, "frame-too-large")
        upstream.close(1009, "frame-too-large")
        break
      }

      val maskKey = ByteArray(4)
      readFully(input, maskKey)
      val payload = ByteArray(length.toInt())
      if (payload.isNotEmpty()) {
        readFully(input, payload)
        for (i in payload.indices) {
          payload[i] = (payload[i].toInt() xor maskKey[i and 3].toInt()).toByte()
        }
      }

      when (opcode) {
        OPCODE_CLOSE -> {
          val closeCode = if (payload.size >= 2) {
            ((payload[0].toInt() and 0xFF) shl 8) or (payload[1].toInt() and 0xFF)
          } else {
            1000
          }
          val closeReason = if (payload.size > 2) {
            String(payload, 2, payload.size - 2, Charsets.UTF_8)
          } else {
            ""
          }
          val safeCode = BotComputerStreamPolicy.sanitizeWireCloseCode(closeCode)
          val safeReason = BotComputerStreamPolicy.safeCloseReason(closeReason)
          bridge.sendCloseAndShutdown(safeCode, safeReason)
          runCatching { upstream.close(safeCode, safeReason) }
          break
        }
        OPCODE_PING -> {
          bridge.sendFrame(OPCODE_PONG, payload)
        }
        OPCODE_PONG -> {
          // Ignore unsolicited pongs.
        }
        OPCODE_TEXT -> {
          if (fin) {
            fragmentedBuffer = null
            forwardClientText(payload, authSent, upstream)
          } else {
            fragmentedBuffer = ByteArrayOutputStream(payload.size).apply { write(payload) }
          }
        }
        OPCODE_CONTINUATION -> {
          val acc = fragmentedBuffer ?: continue
          if (acc.size() + payload.size > BotComputerStreamPolicy.MAX_CLIENT_TEXT_BYTES) {
            fragmentedBuffer = null
            bridge.sendCloseAndShutdown(1009, "frame-too-large")
            upstream.close(1009, "frame-too-large")
            break
          }
          acc.write(payload)
          if (fin) {
            val combined = acc.toByteArray()
            fragmentedBuffer = null
            forwardClientText(combined, authSent, upstream)
          }
        }
        OPCODE_BINARY -> {
          // Client -> Daemon only accepts text JSON frames; ignore binary safely.
        }
        else -> {
          bridge.sendCloseAndShutdown(1002, "unsupported-opcode")
          upstream.close(1002, "unsupported-opcode")
          break
        }
      }
    }
  }

  private fun forwardClientText(payload: ByteArray, authSent: AtomicBoolean, upstream: WebSocket) {
    if (!authSent.get()) return
    val text = String(payload, Charsets.UTF_8)
    // Defense in depth: WebView can never spoof an upstream auth frame.
    if (text.contains("\"t\":\"auth\"") || text.contains("\"t\": \"auth\"")) return
    runCatching { upstream.send(text) }
  }

  private fun computeWebSocketAccept(key: String): String {
    val sha1 = MessageDigest.getInstance("SHA-1")
    val digest = sha1.digest((key + WS_MAGIC_GUID).toByteArray(Charsets.US_ASCII))
    return Base64.encodeToString(digest, Base64.NO_WRAP)
  }

  private fun readHttpRequestHead(input: BufferedInputStream): ParsedHttpHead? {
    var totalHeaderBytes = 0
    fun readLine(limit: Int): String? {
      val bytes = ByteArrayOutputStream()
      while (true) {
        val ch = input.read()
        if (ch < 0) return null
        totalHeaderBytes += 1
        if (totalHeaderBytes > MAX_HEADER_BYTES) return null
        if (ch == 10) {
          val raw = bytes.toByteArray()
          val end = if (raw.isNotEmpty() && raw.last() == 13.toByte()) raw.size - 1 else raw.size
          return String(raw, 0, end, Charsets.ISO_8859_1)
        }
        if (bytes.size() >= limit) return null
        bytes.write(ch)
      }
    }

    val requestLine = readLine(MAX_REQUEST_LINE_BYTES) ?: return null
    val parts = requestLine.split(' ')
    if (parts.size != 3) return null
    val method = parts[0].uppercase(Locale.ROOT)
    val target = parts[1]
    val version = parts[2]
    if (!target.startsWith('/') || target.startsWith("//") || version !in setOf("HTTP/1.1", "HTTP/1.0")) {
      return null
    }

    val headers = ArrayList<Pair<String, String>>()
    while (true) {
      val line = readLine(MAX_HEADER_BYTES) ?: return null
      if (line.isEmpty()) break
      if (headers.size >= MAX_HEADERS) return null
      val colon = line.indexOf(':')
      if (colon <= 0) return null
      val name = line.substring(0, colon).trim()
      val value = line.substring(colon + 1).trim()
      if (name.isEmpty()) return null
      headers.add(name to value)
    }
    return ParsedHttpHead(method, target, headers)
  }

  private fun readFully(input: InputStream, target: ByteArray) {
    var offset = 0
    while (offset < target.size) {
      val read = input.read(target, offset, target.size - offset)
      if (read < 0) throw EOFException("unexpected EOF")
      offset += read
    }
  }

  private fun parseQueryParams(query: String): Map<String, String> {
    val out = HashMap<String, String>()
    if (query.isEmpty()) return out
    for (pair in query.split('&')) {
      val eq = pair.indexOf('=')
      if (eq <= 0) continue
      val key = runCatching { URLDecoder.decode(pair.substring(0, eq), "UTF-8") }.getOrNull() ?: continue
      val value = runCatching { URLDecoder.decode(pair.substring(eq + 1), "UTF-8") }.getOrNull() ?: continue
      out[key] = value
    }
    return out
  }

  private fun randomSecret(): String {
    val bytes = ByteArray(BotComputerStreamPolicy.BOOTSTRAP_SECRET_BYTES)
    random.nextBytes(bytes)
    return Base64Url.encode(bytes)
  }

  private fun writeSimpleError(output: OutputStream, status: Int, reason: String, message: String) {
    val body = message.toByteArray(Charsets.UTF_8)
    val head = "HTTP/1.1 $status $reason\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    runCatching {
      output.write(head.toByteArray(Charsets.US_ASCII))
      output.write(body)
      output.flush()
    }
  }

  private fun downscaleJpegToBase64(packet: ByteArray, offset: Int, length: Int): String? {
    if (offset < 0 || length <= 0 || offset + length > packet.size) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(packet, offset, length, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sampleSize = 1
    while (bounds.outWidth / (sampleSize * 2) >= BotComputerStreamPolicy.SNAPSHOT_MAX_WIDTH) {
      sampleSize *= 2
    }
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val decoded = BitmapFactory.decodeByteArray(packet, offset, length, decodeOpts) ?: return null
    var scaled: Bitmap? = null
    return try {
      val target = if (decoded.width > BotComputerStreamPolicy.SNAPSHOT_MAX_WIDTH) {
        val targetHeight = (decoded.height.toLong() * BotComputerStreamPolicy.SNAPSHOT_MAX_WIDTH / decoded.width)
          .toInt().coerceAtLeast(1)
        Bitmap.createScaledBitmap(decoded, BotComputerStreamPolicy.SNAPSHOT_MAX_WIDTH, targetHeight, true).also {
          scaled = it
        }
      } else {
        decoded
      }
      val out = ByteArrayOutputStream(24 * 1024)
      if (!target.compress(Bitmap.CompressFormat.JPEG, 62, out)) return null
      Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    } catch (_: Throwable) {
      null
    } finally {
      if (scaled != null && scaled !== decoded) scaled?.recycle()
      decoded.recycle()
    }
  }

  private fun closeQuietly(closeable: Closeable?) {
    try { closeable?.close() } catch (_: IOException) { /* Best-effort teardown. */ }
  }

  private data class SnapshotFrame(
    val seq: Long,
    val width: Int,
    val height: Int,
    val timestampMs: Double,
    val jpegBase64: String,
  )

  private class SnapshotStreamSession(
    val id: String,
    val streamSessionId: String,
    val ticketRef: AtomicReference<String?>,
    val operationIsCurrent: () -> Boolean,
  ) {
    val closed = AtomicBoolean(false)
    val activeUpstream = AtomicReference<WebSocket?>(null)
    val latestFrame = AtomicReference<SnapshotFrame?>(null)
    @Volatile var lastDecodeAtMs: Long = 0L
    @Volatile var closeCode: Int = 1000
    @Volatile var closeReason: String = ""

    fun close(closeCode: Int = 1000, closeReason: String = "closed") {
      if (!closed.compareAndSet(false, true)) return
      this.closeCode = closeCode
      this.closeReason = closeReason
      ticketRef.set(null)
      latestFrame.set(null)
      activeUpstream.getAndSet(null)?.let { ws ->
        runCatching { ws.close(1000, BotComputerStreamPolicy.safeCloseReason(closeReason)) }
        runCatching { ws.cancel() }
      }
    }
  }

  private data class ParsedHttpHead(
    val method: String,
    val target: String,
    val headers: List<Pair<String, String>>,
  )

  private class LocalWebSocketBridge(
    private val socket: Socket,
    private val output: OutputStream,
  ) {
    private val writeLock = Any()
    private val closed = AtomicBoolean(false)

    fun sendFrame(opcode: Int, payload: ByteArray): Boolean {
      if (closed.get()) return false
      return synchronized(writeLock) {
        if (closed.get()) return@synchronized false
        try {
          writeUnmaskedFrameLocked(opcode, payload)
          true
        } catch (_: IOException) {
          closed.set(true)
          runCatching { socket.close() }
          false
        }
      }
    }

    fun sendCloseAndShutdown(code: Int, reason: String) {
      if (!closed.compareAndSet(false, true)) return
      val safeCode = BotComputerStreamPolicy.sanitizeWireCloseCode(code)
      val reasonBytes = BotComputerStreamPolicy.safeCloseReason(reason).toByteArray(Charsets.UTF_8)
      val payload = ByteArray(2 + reasonBytes.size)
      payload[0] = ((safeCode ushr 8) and 0xFF).toByte()
      payload[1] = (safeCode and 0xFF).toByte()
      System.arraycopy(reasonBytes, 0, payload, 2, reasonBytes.size)
      synchronized(writeLock) {
        runCatching { writeUnmaskedFrameLocked(OPCODE_CLOSE, payload) }
        runCatching { socket.close() }
      }
    }

    fun shutdownQuietly() {
      closed.set(true)
      runCatching { socket.close() }
    }

    private fun writeUnmaskedFrameLocked(opcode: Int, payload: ByteArray) {
      val len = payload.size
      val header = when {
        len < 126 -> byteArrayOf((0x80 or (opcode and 0x0F)).toByte(), len.toByte())
        len <= 65_535 -> byteArrayOf(
          (0x80 or (opcode and 0x0F)).toByte(),
          126.toByte(),
          ((len ushr 8) and 0xFF).toByte(),
          (len and 0xFF).toByte(),
        )
        else -> {
          val longLen = len.toLong()
          byteArrayOf(
            (0x80 or (opcode and 0x0F)).toByte(),
            127.toByte(),
            ((longLen ushr 56) and 0xFF).toByte(),
            ((longLen ushr 48) and 0xFF).toByte(),
            ((longLen ushr 40) and 0xFF).toByte(),
            ((longLen ushr 32) and 0xFF).toByte(),
            ((longLen ushr 24) and 0xFF).toByte(),
            ((longLen ushr 16) and 0xFF).toByte(),
            ((longLen ushr 8) and 0xFF).toByte(),
            (longLen and 0xFF).toByte(),
          )
        }
      }
      output.write(header)
      if (payload.isNotEmpty()) output.write(payload)
      output.flush()
    }
  }

  private class StreamProxySession(
    val id: String,
    val server: ServerSocket,
    val localPort: Int,
    val tailnetUrl: String,
    val targetHost: String,
    val expectedSpkiB64: String,
    val streamSessionId: String,
    val ticketRef: AtomicReference<String?>,
    val viewerHtmlBytes: ByteArray,
    val bootstrapNonce: ByteArray,
    val localCookie: ByteArray,
    val localCookieText: String,
    val operationIsCurrent: () -> Boolean,
  ) {
    val closed = AtomicBoolean(false)
    val bootstrapConsumed = AtomicBoolean(false)
    val streamAttached = AtomicBoolean(false)
    val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
    val activeBridge = AtomicReference<LocalWebSocketBridge?>(null)
    val activeUpstream = AtomicReference<WebSocket?>(null)

    fun close(closeCode: Int = 1000, closeReason: String = "closed") {
      if (!closed.compareAndSet(false, true)) return
      ticketRef.set(null)
      bootstrapNonce.fill(0)
      localCookie.fill(0)
      runCatching { server.close() }
      activeBridge.getAndSet(null)?.sendCloseAndShutdown(closeCode, closeReason)
      activeUpstream.getAndSet(null)?.let { ws ->
        runCatching { ws.close(1000, BotComputerStreamPolicy.safeCloseReason(closeReason)) }
        runCatching { ws.cancel() }
      }
      activeSockets.forEach { runCatching { it.close() } }
      activeSockets.clear()
    }
  }

  private companion object {
    const val WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    const val OPCODE_CONTINUATION = 0x0
    const val OPCODE_TEXT = 0x1
    const val OPCODE_BINARY = 0x2
    const val OPCODE_CLOSE = 0x8
    const val OPCODE_PING = 0x9
    const val OPCODE_PONG = 0xA

    const val LOCAL_READ_TIMEOUT_MS = 15_000
    const val MAX_REQUEST_LINE_BYTES = 8 * 1024
    const val MAX_HEADER_BYTES = 32 * 1024
    const val MAX_HEADERS = 64

    val FALLBACK_VIEWER_HTML = """
      <!doctype html>
      <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
      <style>html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;display:flex;align-items:center;justify-content:center}canvas{max-width:100%;max-height:100%;display:block}</style></head>
      <body><canvas id="c" width="1280" height="800"></canvas><script>
      (function(){var c=document.getElementById('c'),x=c.getContext('2d'),ws=new WebSocket('ws://127.0.0.1:'+location.port+'/stream');ws.binaryType='arraybuffer';
      ws.onmessage=function(e){if(e.data instanceof ArrayBuffer&&e.data.byteLength>17){var v=new DataView(e.data);if(v.getUint8(0)!==1)return;var w=v.getUint16(13,false),h=v.getUint16(15,false);if(w>0&&h>0&&(c.width!==w||c.height!==h)){c.width=w;c.height=h;}var b=new Blob([new Uint8Array(e.data,17)],{type:'image/jpeg'});createImageBitmap(b).then(function(bm){x.drawImage(bm,0,0);bm.close();}).catch(function(){});}};
      ws.onclose=function(ev){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({t:'viewer/closed',code:ev.code,reason:ev.reason||''}));};})();
      </script></body></html>
    """.trimIndent()
  }
}
