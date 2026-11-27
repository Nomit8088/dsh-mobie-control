package dev.dshmobile.nativemod

import android.webkit.CookieManager
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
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
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Per-preview-session loopback (`127.0.0.1:<ephemeralPort>`) HTTP + WebSocket bridge
 * forwarding Android WebView requests to the authenticated Host Bridge over
 * [PinnedClientCache] (Tailnet SOCKS5 + SPKI pinning).
 *
 * Security invariants:
 *  - Bound strictly to IPv4 loopback (`127.0.0.1`) with an OS ephemeral port.
 *  - Rejects non-loopback peers and any `Host` header other than `127.0.0.1:<localPort>`.
 *  - WebView authenticates once via a single-use 256-bit bootstrap nonce which sets an
 *    `HttpOnly; SameSite=Strict` cookie (`__cetus_dev_preview`). Every subsequent HTTP
 *    and WebSocket request must carry that cookie; the cookie is stripped before forwarding.
 *  - The Bridge preview token (`X-Cetus-Preview-Token`) is injected natively on the
 *    pinned Tailnet hop and never exposed to the WebView or webpage JS.
 */
internal class DevPreviewLocalProxy(
  private val clients: PinnedClientCache,
) {
  private val random = SecureRandom()
  private val sessions = ConcurrentHashMap<String, ProxySession>()
  private val workers: ExecutorService = Executors.newCachedThreadPool { task ->
    Thread(task, "cetus-dev-preview-proxy").apply { isDaemon = true }
  }
  @Volatile private var disposed = false

  fun start(
    targetOrigin: String,
    expectedSpkiB64: String,
    previewId: String,
    previewToken: String,
    initialPath: String,
    operationIsCurrent: () -> Boolean,
  ): Map<String, Any> {
    if (disposed) throw PinnedTransportException("ERR_SOCKET_CLOSED", "预览代理已停止")
    if (!PIN_PATTERN.matches(expectedSpkiB64)) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid SPKI pin")
    }
    if (!PREVIEW_ID_PATTERN.matches(previewId) || !PREVIEW_TOKEN_PATTERN.matches(previewToken)) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid preview credentials")
    }
    val parsedOrigin = targetOrigin.trim().toHttpUrlOrNull()
      ?: throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid bridge origin")
    if (!parsedOrigin.isHttps || !isTailnetHost(parsedOrigin.host)) {
      throw PinnedTransportException("ERR_URL_NOT_SECURE", "dev preview requires a Tailnet https:// origin")
    }
    val safeInitialPath = sanitizeLocalPath(initialPath)
    if (!operationIsCurrent()) {
      throw PinnedTransportException("ERR_REQUEST_CANCELLED", "网络连接已更新")
    }
    // Validate that the Tailnet route is currently ready before opening a local port.
    val initialClient = clients.get(expectedSpkiB64, parsedOrigin.host)
    if (!initialClient.isCurrent()) {
      throw PinnedTransportException("ERR_REQUEST_CANCELLED", "网络连接已更新")
    }

    val listener = ServerSocket()
    try {
      listener.reuseAddress = false
      listener.bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0), 32)
    } catch (error: Throwable) {
      closeQuietly(listener)
      throw PinnedTransportException("ERR_TRANSPORT", "无法启动本机预览桥接服务", null, error)
    }

    val localSessionId = "lp_" + UUID.randomUUID().toString().replace("-", "")
    val bootstrapNonce = randomSecret()
    val localCookie = randomSecret()
    val session = ProxySession(
      id = localSessionId,
      server = listener,
      localPort = listener.localPort,
      targetHost = parsedOrigin.host,
      targetPort = parsedOrigin.port,
      expectedSpkiB64 = expectedSpkiB64,
      previewId = previewId,
      previewToken = previewToken,
      bootstrapNonce = bootstrapNonce.toByteArray(Charsets.US_ASCII),
      localCookie = localCookie.toByteArray(Charsets.US_ASCII),
      localCookieText = localCookie,
      operationIsCurrent = operationIsCurrent,
    )
    sessions[localSessionId] = session
    workers.execute { acceptLoop(session) }

    val localOrigin = "http://127.0.0.1:${listener.localPort}"
    val encodedNext = java.net.URLEncoder.encode(safeInitialPath, "UTF-8")
    val bootstrapUrl = "$localOrigin$AUTH_PATH?nonce=$bootstrapNonce&next=$encodedNext"
    return mapOf(
      "localSessionId" to localSessionId,
      "localOrigin" to localOrigin,
      "bootstrapUrl" to bootstrapUrl,
      "port" to listener.localPort,
    )
  }

  fun stop(localSessionId: String): Boolean {
    val session = sessions.remove(localSessionId) ?: return false
    session.close()
    clearWebViewCookiesBestEffort()
    return true
  }

  fun stopAll() {
    val all = sessions.values.toList()
    sessions.clear()
    all.forEach { it.close() }
    if (all.isNotEmpty()) clearWebViewCookiesBestEffort()
  }

  fun dispose() {
    disposed = true
    stopAll()
    workers.shutdownNow()
  }

  private fun clearWebViewCookiesBestEffort() {
    runCatching {
      CookieManager.getInstance().removeSessionCookies(null)
    }
  }

  private fun acceptLoop(session: ProxySession) {
    while (!session.closed.get() && !disposed) {
      val client = try {
        session.server.accept()
      } catch (_: IOException) {
        break
      }
      if (session.closed.get() || disposed || !session.operationIsCurrent()) {
        closeQuietly(client)
        session.close()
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
          // Per-connection error is isolated.
        } finally {
          session.activeSockets.remove(client)
          closeQuietly(client)
        }
      }
    }
  }

  private fun handleClient(session: ProxySession, client: Socket) {
    client.soTimeout = LOCAL_READ_TIMEOUT_MS
    val input = BufferedInputStream(client.getInputStream(), 8192)
    val output = client.getOutputStream()

    val parsed = readHttpRequestHead(input) ?: run {
      writeSimpleError(output, 400, "Bad Request", "Malformed HTTP request")
      return
    }

    val expectedHost = "127.0.0.1:${session.localPort}"
    val hostHeader = parsed.headers.firstOrNull { it.first.equals("host", ignoreCase = true) }?.second?.trim()
    if (hostHeader != expectedHost) {
      writeSimpleError(output, 403, "Forbidden", "Invalid Host header")
      return
    }

    val qIdx = parsed.target.indexOf('?')
    val pathOnly = if (qIdx >= 0) parsed.target.substring(0, qIdx) else parsed.target
    val queryString = if (qIdx >= 0) parsed.target.substring(qIdx + 1) else ""

    if (pathOnly == AUTH_PATH) {
      handleBootstrapAuth(session, parsed.method, queryString, output)
      return
    }

    if (!verifyLocalCookie(session, parsed.headers)) {
      writeSimpleError(output, 403, "Forbidden", "Preview authentication required")
      return
    }

    if (session.closed.get() || !session.operationIsCurrent()) {
      writeSimpleError(output, 401, "Unauthorized", "Preview session retired")
      return
    }

    val isUpgrade = parsed.method == "GET" &&
      parsed.headers.any { it.first.equals("upgrade", ignoreCase = true) && it.second.trim().equals("websocket", ignoreCase = true) }

    if (isUpgrade) {
      handleWebSocketUpgrade(session, parsed, client, input, output)
    } else {
      handleHttpForward(session, parsed, input, output)
    }
  }

  private fun handleBootstrapAuth(
    session: ProxySession,
    method: String,
    queryString: String,
    output: OutputStream,
  ) {
    if (method != "GET") {
      writeSimpleError(output, 405, "Method Not Allowed", "GET required")
      return
    }
    val params = parseQueryParams(queryString)
    val nonce = params["nonce"] ?: ""
    val nextRaw = params["next"] ?: "/"
    val nonceMatches = MessageDigest.isEqual(session.bootstrapNonce, nonce.toByteArray(Charsets.US_ASCII))
    if (!nonceMatches || !session.bootstrapConsumed.compareAndSet(false, true)) {
      writeSimpleError(output, 403, "Forbidden", "Invalid or already used preview bootstrap token")
      return
    }
    val safeNext = runCatching { sanitizeLocalPath(nextRaw) }.getOrDefault("/")
    val response = buildString {
      append("HTTP/1.1 302 Found\r\n")
      append("Location: ").append(safeNext).append("\r\n")
      append("Set-Cookie: ").append(COOKIE_NAME).append("=").append(session.localCookieText)
        .append("; Path=/; HttpOnly; SameSite=Strict\r\n")
      append("Cache-Control: no-store\r\n")
      append("Content-Length: 0\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(response.toByteArray(Charsets.US_ASCII))
    output.flush()
  }

  private fun handleHttpForward(
    session: ProxySession,
    parsed: ParsedHttpHead,
    input: BufferedInputStream,
    output: OutputStream,
  ) {
    if (parsed.method !in ALLOWED_HTTP_METHODS) {
      writeSimpleError(output, 405, "Method Not Allowed", "Method not permitted")
      return
    }

    val bodyBytes = try {
      readRequestBody(parsed, input)
    } catch (error: BodyTooLargeException) {
      writeSimpleError(output, 413, "Payload Too Large", error.message ?: "Request body too large")
      return
    } catch (_: IOException) {
      writeSimpleError(output, 400, "Bad Request", "Failed to read request body")
      return
    }

    val pinnedClient = try {
      clients.get(session.expectedSpkiB64, session.targetHost)
    } catch (error: Throwable) {
      writeSimpleError(output, 502, "Bad Gateway", error.message ?: "Tailnet route unavailable")
      return
    }
    if (!pinnedClient.isCurrent() || !session.operationIsCurrent()) {
      writeSimpleError(output, 502, "Bad Gateway", "Network route retired")
      return
    }

    val upstreamPath = "/mobile/v3/dev-preview/${session.previewId}${parsed.target}"
    val targetUrl = "https://${formatHostForUrl(session.targetHost)}:${session.targetPort}$upstreamPath"
    val requestBuilder = Request.Builder().url(targetUrl)

    var contentTypeHeader: String? = null
    for ((rawName, value) in parsed.headers) {
      val name = rawName.lowercase(Locale.ROOT)
      if (name in SKIP_REQUEST_HEADERS || name.startsWith("x-cetus-")) continue
      if (name == "cookie") {
        val cleaned = stripInternalCookie(value)
        if (cleaned.isNotEmpty()) requestBuilder.addHeader("Cookie", cleaned)
        continue
      }
      if (name == "content-type") {
        contentTypeHeader = value
        continue
      }
      requestBuilder.addHeader(rawName, value)
    }
    requestBuilder.header(BRIDGE_TOKEN_HEADER, session.previewToken)

    val hasBody = parsed.method in setOf("POST", "PUT", "PATCH", "DELETE")
    if (hasBody) {
      val mediaType = contentTypeHeader?.toMediaTypeOrNull()
      requestBuilder.method(parsed.method, (bodyBytes ?: ByteArray(0)).toRequestBody(mediaType))
    } else if (parsed.method == "HEAD") {
      requestBuilder.head()
    } else if (parsed.method == "OPTIONS") {
      requestBuilder.method("OPTIONS", null)
    } else {
      requestBuilder.get()
    }

    val call = pinnedClient.httpClient.newCall(requestBuilder.build())
    session.activeCalls.add(call)
    try {
      call.execute().use { response ->
        if (session.closed.get() || !session.operationIsCurrent() || !pinnedClient.isCurrent()) {
          writeSimpleError(output, 502, "Bad Gateway", "Preview session closed")
          return
        }
        val statusText = response.message.ifEmpty { defaultReason(response.code) }
        val responseBodyStream = if (parsed.method == "HEAD") null else response.body?.byteStream()
        val headerBuilder = StringBuilder()
        headerBuilder.append("HTTP/1.1 ").append(response.code).append(' ').append(statusText).append("\r\n")
        for (i in 0 until response.headers.size) {
          val name = response.headers.name(i)
          val lower = name.lowercase(Locale.ROOT)
          if (lower in SKIP_RESPONSE_HEADERS) continue
          val value = response.headers.value(i)
          if (lower == "set-cookie" && value.trim().lowercase(Locale.ROOT).startsWith("$COOKIE_NAME=")) continue
          headerBuilder.append(name).append(": ").append(value).append("\r\n")
        }
        headerBuilder.append("Connection: close\r\n\r\n")
        output.write(headerBuilder.toString().toByteArray(Charsets.ISO_8859_1))

        if (responseBodyStream != null) {
          val buffer = ByteArray(16 * 1024)
          var total = 0L
          while (!session.closed.get()) {
            val read = responseBodyStream.read(buffer)
            if (read < 0) break
            total += read
            if (total > MAX_RESPONSE_BODY_BYTES) break
            output.write(buffer, 0, read)
          }
        }
        output.flush()
      }
    } catch (_: Throwable) {
      runCatching { writeSimpleError(output, 502, "Bad Gateway", "Failed to reach host dev server") }
    } finally {
      session.activeCalls.remove(call)
    }
  }

  private fun handleWebSocketUpgrade(
    session: ProxySession,
    parsed: ParsedHttpHead,
    client: Socket,
    clientInput: BufferedInputStream,
    clientOutput: OutputStream,
  ) {
    val pinnedClient = try {
      clients.get(session.expectedSpkiB64, session.targetHost)
    } catch (_: Throwable) {
      writeSimpleError(clientOutput, 502, "Bad Gateway", "Tailnet route unavailable")
      return
    }
    val upstream = try {
      pinnedClient.openPinnedSocket(session.targetHost, session.targetPort, CONNECT_TIMEOUT_MS)
    } catch (_: Throwable) {
      writeSimpleError(clientOutput, 502, "Bad Gateway", "WebSocket upstream connection failed")
      return
    }

    session.activeSockets.add(upstream)
    try {
      client.soTimeout = 0
      val upstreamPath = "/mobile/v3/dev-preview/${session.previewId}${parsed.target}"
      val reqLines = StringBuilder()
      reqLines.append("GET ").append(upstreamPath).append(" HTTP/1.1\r\n")
      reqLines.append("Host: ").append(formatHostForUrl(session.targetHost)).append(':').append(session.targetPort).append("\r\n")
      reqLines.append(BRIDGE_TOKEN_HEADER).append(": ").append(session.previewToken).append("\r\n")
      for ((rawName, value) in parsed.headers) {
        val lower = rawName.lowercase(Locale.ROOT)
        if (lower == "host" || lower.startsWith("x-cetus-") || lower == "proxy-connection") continue
        if (lower == "cookie") {
          val cleaned = stripInternalCookie(value)
          if (cleaned.isNotEmpty()) reqLines.append("Cookie: ").append(cleaned).append("\r\n")
          continue
        }
        reqLines.append(rawName).append(": ").append(value).append("\r\n")
      }
      reqLines.append("\r\n")
      val upstreamOut = upstream.getOutputStream()
      val upstreamIn = upstream.getInputStream()
      upstreamOut.write(reqLines.toString().toByteArray(Charsets.ISO_8859_1))
      upstreamOut.flush()

      val pumpUpstreamToClient = workers.submit {
        pipeStreams(upstreamIn, clientOutput, session)
        closeQuietly(client)
      }
      pipeStreams(clientInput, upstreamOut, session)
      closeQuietly(upstream)
      runCatching { pumpUpstreamToClient.get() }
    } finally {
      session.activeSockets.remove(upstream)
      closeQuietly(upstream)
    }
  }

  private fun pipeStreams(source: InputStream, sink: OutputStream, session: ProxySession) {
    val buffer = ByteArray(8192)
    try {
      while (!session.closed.get()) {
        val n = source.read(buffer)
        if (n < 0) break
        sink.write(buffer, 0, n)
        sink.flush()
      }
    } catch (_: IOException) {
      // Stream terminated.
    }
  }

  private fun verifyLocalCookie(session: ProxySession, headers: List<Pair<String, String>>): Boolean {
    for ((name, value) in headers) {
      if (!name.equals("cookie", ignoreCase = true)) continue
      for (part in value.split(';')) {
        val eq = part.indexOf('=')
        if (eq <= 0) continue
        val cookieName = part.substring(0, eq).trim()
        if (cookieName == COOKIE_NAME) {
          val cookieVal = part.substring(eq + 1).trim()
          if (MessageDigest.isEqual(session.localCookie, cookieVal.toByteArray(Charsets.US_ASCII))) {
            return true
          }
        }
      }
    }
    return false
  }

  private fun stripInternalCookie(rawCookie: String): String {
    return rawCookie.split(';')
      .map { it.trim() }
      .filter { item ->
        val eq = item.indexOf('=')
        eq > 0 && item.substring(0, eq).trim() != COOKIE_NAME
      }
      .joinToString("; ")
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

  private fun readRequestBody(parsed: ParsedHttpHead, input: BufferedInputStream): ByteArray? {
    val transferEncoding = parsed.headers.firstOrNull { it.first.equals("transfer-encoding", ignoreCase = true) }?.second
    if (transferEncoding != null && transferEncoding.lowercase(Locale.ROOT).contains("chunked")) {
      val out = ByteArrayOutputStream()
      while (true) {
        val sizeLine = readAsciiLine(input, 64) ?: throw IOException("truncated chunk size")
        val hexPart = sizeLine.substringBefore(';').trim()
        val chunkSize = hexPart.toIntOrNull(16) ?: throw IOException("invalid chunk size")
        if (chunkSize < 0) throw IOException("negative chunk size")
        if (chunkSize == 0) {
          // Consume trailing headers until blank line.
          while (true) {
            val trailer = readAsciiLine(input, 4096) ?: break
            if (trailer.isEmpty()) break
          }
          break
        }
        if (out.size() + chunkSize > MAX_REQUEST_BODY_BYTES) {
          throw BodyTooLargeException("Request body exceeds 4 MiB limit")
        }
        val buf = ByteArray(chunkSize)
        readFully(input, buf)
        out.write(buf)
        readAsciiLine(input, 4) // CRLF after chunk
      }
      return out.toByteArray()
    }

    val contentLengthRaw = parsed.headers.firstOrNull { it.first.equals("content-length", ignoreCase = true) }?.second?.trim()
      ?: return null
    val contentLength = contentLengthRaw.toIntOrNull() ?: throw IOException("invalid content-length")
    if (contentLength < 0) throw IOException("negative content-length")
    if (contentLength > MAX_REQUEST_BODY_BYTES) {
      throw BodyTooLargeException("Request body exceeds 4 MiB limit")
    }
    if (contentLength == 0) return ByteArray(0)
    val body = ByteArray(contentLength)
    readFully(input, body)
    return body
  }

  private fun readAsciiLine(input: InputStream, maxLen: Int): String? {
    val out = ByteArrayOutputStream()
    while (true) {
      val ch = input.read()
      if (ch < 0) return null
      if (ch == 10) {
        val raw = out.toByteArray()
        val end = if (raw.isNotEmpty() && raw.last() == 13.toByte()) raw.size - 1 else raw.size
        return String(raw, 0, end, Charsets.US_ASCII)
      }
      if (out.size() >= maxLen) throw IOException("line too long")
      out.write(ch)
    }
  }

  private fun readFully(input: InputStream, target: ByteArray) {
    var offset = 0
    while (offset < target.size) {
      val read = input.read(target, offset, target.size - offset)
      if (read < 0) throw IOException("unexpected EOF")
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

  private fun sanitizeLocalPath(raw: String): String {
    val trimmed = raw.trim().ifEmpty { "/" }
    if (
      trimmed.length > 2048 ||
      !trimmed.startsWith('/') ||
      trimmed.startsWith("//") ||
      trimmed.contains('\\') ||
      trimmed.contains('#') ||
      trimmed.any { it.code < 0x21 || it.code == 0x7f }
    ) {
      throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid initial preview path")
    }
    return trimmed
  }

  private fun formatHostForUrl(host: String): String =
    if (host.contains(':') && !host.startsWith('[')) "[$host]" else host

  private fun randomSecret(): String {
    val bytes = ByteArray(32)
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

  private fun defaultReason(code: Int): String = when (code) {
    200 -> "OK"
    201 -> "Created"
    204 -> "No Content"
    301 -> "Moved Permanently"
    302 -> "Found"
    304 -> "Not Modified"
    400 -> "Bad Request"
    401 -> "Unauthorized"
    403 -> "Forbidden"
    404 -> "Not Found"
    500 -> "Internal Server Error"
    502 -> "Bad Gateway"
    504 -> "Gateway Timeout"
    else -> "Status"
  }

  private fun closeQuietly(closeable: Closeable?) {
    try { closeable?.close() } catch (_: IOException) { /* Best-effort teardown. */ }
  }

  private data class ParsedHttpHead(
    val method: String,
    val target: String,
    val headers: List<Pair<String, String>>,
  )

  private class BodyTooLargeException(message: String) : IOException(message)

  private class ProxySession(
    val id: String,
    val server: ServerSocket,
    val localPort: Int,
    val targetHost: String,
    val targetPort: Int,
    val expectedSpkiB64: String,
    val previewId: String,
    val previewToken: String,
    val bootstrapNonce: ByteArray,
    val localCookie: ByteArray,
    val localCookieText: String,
    val operationIsCurrent: () -> Boolean,
  ) {
    val closed = AtomicBoolean(false)
    val bootstrapConsumed = AtomicBoolean(false)
    val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
    val activeCalls = ConcurrentHashMap.newKeySet<Call>()

    fun close() {
      if (!closed.compareAndSet(false, true)) return
      bootstrapNonce.fill(0)
      localCookie.fill(0)
      runCatching { server.close() }
      activeCalls.forEach { runCatching { it.cancel() } }
      activeCalls.clear()
      activeSockets.forEach { runCatching { it.close() } }
      activeSockets.clear()
    }
  }

  private companion object {
    const val AUTH_PATH = "/__cetus_preview_auth"
    const val COOKIE_NAME = "__cetus_dev_preview"
    const val BRIDGE_TOKEN_HEADER = "X-Cetus-Preview-Token"
    const val LOCAL_READ_TIMEOUT_MS = 15_000
    const val CONNECT_TIMEOUT_MS = 10_000
    const val MAX_REQUEST_LINE_BYTES = 8 * 1024
    const val MAX_HEADER_BYTES = 32 * 1024
    const val MAX_HEADERS = 128
    const val MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024
    const val MAX_RESPONSE_BODY_BYTES = 16L * 1024L * 1024L

    val PIN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
    val PREVIEW_ID_PATTERN = Regex("^dp_[A-Za-z0-9_-]{16,64}$")
    val PREVIEW_TOKEN_PATTERN = Regex("^[A-Za-z0-9_-]{32,128}$")
    val ALLOWED_HTTP_METHODS = setOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
    val SKIP_REQUEST_HEADERS = setOf("host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "content-length", "upgrade")
    val SKIP_RESPONSE_HEADERS = setOf("connection", "keep-alive", "transfer-encoding", "proxy-connection")
  }
}
