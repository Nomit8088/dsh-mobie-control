package dev.dshmobile.nativemod

import java.security.MessageDigest
import java.util.Locale

/**
 * Portable policy for the Android native Mac computer stream bridge (`bot/v1/computer`).
 *
 * Deliberately free of Android and OkHttp types so it can be compiled and exercised
 * on a plain JVM (see [BotComputerStreamPolicyTest]).
 *
 * Invariants enforced here:
 *  - Upstream stream URL MUST be canonical `wss://<tailnet-host>:<port>/computer/v1/stream`
 *    (reusing [isTailnetHost]; rejects plaintext, public DNS, LAN, loopback, wildcard,
 *    missing/invalid port, userinfo, query, fragment, whitespace, and non-standard paths).
 *  - Expected TLS SPKI pin MUST be a 43-character unpadded base64url SHA-256 digest
 *    (`^[A-Za-z0-9_-]{43}$`).
 *  - `sessionId` and one-time `ticket` strictly match `@dsh-mobile/protocol` `bot-computer.ts`.
 *  - Loopback proxy enforces exact `Host: 127.0.0.1:<localPort>`, single-use 256-bit
 *    bootstrap nonce (`43`-char base64url), and `HttpOnly; SameSite=Strict` session cookie.
 *  - Upstream auth first-frame JSON (`{ "t": "auth", "sessionId": "...", "ticket": "..." }`)
 *    is constructed natively so `ticket` is never exposed to WebView JS.
 */
internal class BotComputerStreamException(val code: String, message: String) : Exception(message) {
  companion object {
    const val INVALID_URL = "ERR_COMPUTER_INVALID_URL"
    const val INSECURE_TRANSPORT = "ERR_COMPUTER_INSECURE_TRANSPORT"
    const val INVALID_ARGUMENT = "ERR_INVALID_ARGUMENT"
    const val STALE_GENERATION = "ERR_COMPUTER_STALE_GENERATION"
    const val PROXY_CLOSED = "ERR_SOCKET_CLOSED"
    const val TRANSPORT = "ERR_TRANSPORT"
  }
}

internal data class ParsedBotComputerStreamUrl(
  val url: String,
  val host: String,
  val port: Int,
  val path: String,
)

internal data class ParsedBotComputerVideoFrameHeader(
  val seq: Long,
  val timestampMs: Double,
  val width: Int,
  val height: Int,
  val jpegOffset: Int,
  val jpegLength: Int,
)

internal object BotComputerStreamPolicy {
  const val STREAM_PATH = "/computer/v1/stream"
  const val AUTH_PATH = "/__cetus_computer_auth"
  const val LOCAL_STREAM_PATH = "/stream"
  const val COOKIE_NAME = "__cetus_bot_computer"
  const val VIDEO_FRAME_TYPE = 0x01
  const val VIDEO_FRAME_HEADER_BYTES = 17
  const val MAX_URL_LENGTH = 512
  const val MAX_VIEWER_HTML_BYTES = 262_144 // 256 KiB
  const val MAX_CLIENT_TEXT_BYTES = 16_384 // Matches mac-computer-daemon stream-server.ts
  const val MAX_UPSTREAM_FRAME_BYTES = 2 * 1024 * 1024 // 2 MiB (covers 1.5 MiB JPEG + 17B header)
  const val MAX_CLOSE_REASON_BYTES = 123
  const val BOOTSTRAP_SECRET_BYTES = 32 // 256-bit
  const val SNAPSHOT_MAX_WIDTH = 480
  const val SNAPSHOT_MIN_INTERVAL_MS = 2_000L

  const val CLOSE_CODE_AUTH_FAILED = 4001
  const val CLOSE_CODE_AUTH_REJECTED = 4003
  const val CLOSE_CODE_REVOKED = 4008
  const val CLOSE_CODE_REPLACED = 4009

  private val PIN_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
  private val SESSION_ID_PATTERN = Regex("^[A-Za-z0-9._:-]{1,128}$")
  private val TICKET_PATTERN = Regex("^[A-Za-z0-9_-]{32,256}$")
  private val BOOTSTRAP_NONCE_PATTERN = Regex("^[A-Za-z0-9_-]{43}$")
  private val PORT_PATTERN = Regex("^[1-9][0-9]{0,4}$")
  private val IPV4_OCTET_PATTERN = Regex("^(0|[1-9][0-9]{0,2})$")
  private val DNS_LABEL_PATTERN = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
  private val IPV6_TAILNET_PATTERN = Regex("^fd7a:115c:a1e0:[0-9a-f:]{1,32}$")
  private val WS_KEY_PATTERN = Regex("^[A-Za-z0-9+/]{22}==$")

  /**
   * Validates canonical `wss://<tailnet-host>:<port>/computer/v1/stream`.
   * Reuses [isTailnetHost] and enforces strict canonical syntax aligned with
   * `parseBotComputerTailnetUrl` in `packages/mobile-protocol/src/bot-computer.ts`.
   */
  fun parseStreamUrl(raw: String): ParsedBotComputerStreamUrl {
    if (raw.isEmpty() || raw.length > MAX_URL_LENGTH) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "invalid computer stream url length")
    }
    if (raw.any { it.isWhitespace() || it.isISOControl() }) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "computer stream url must not contain whitespace or control characters")
    }
    if (raw.contains('@') || raw.contains('?') || raw.contains('#') || raw.contains('\\')) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "computer stream url must not contain userinfo, query, or fragment")
    }
    if (!raw.startsWith("wss://")) {
      throw BotComputerStreamException(BotComputerStreamException.INSECURE_TRANSPORT, "computer stream requires wss:// over Tailnet")
    }

    val afterScheme = raw.substring("wss://".length)
    val slashIdx = afterScheme.indexOf('/')
    if (slashIdx <= 0) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "computer stream url must end with $STREAM_PATH")
    }
    val authority = afterScheme.substring(0, slashIdx)
    val path = afterScheme.substring(slashIdx)
    if (path != STREAM_PATH) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "computer stream url path must be exactly $STREAM_PATH")
    }

    val host: String
    val portRaw: String
    if (authority.startsWith("[")) {
      val closeBracket = authority.indexOf(']')
      if (closeBracket <= 1 || closeBracket + 2 > authority.length || authority[closeBracket + 1] != ':') {
        throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "invalid IPv6 host or missing port in computer stream url")
      }
      host = authority.substring(1, closeBracket)
      portRaw = authority.substring(closeBracket + 2)
      if (!IPV6_TAILNET_PATTERN.matches(host) || !isTailnetHost(host)) {
        throw BotComputerStreamException(BotComputerStreamException.INSECURE_TRANSPORT, "computer stream host must be a Tailnet IPv6 address")
      }
      val canonicalCheck = "wss://[$host]:$portRaw$STREAM_PATH"
      if (canonicalCheck != raw) {
        throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "non-canonical computer stream url")
      }
    } else {
      val colonIdx = authority.lastIndexOf(':')
      if (colonIdx <= 0 || authority.indexOf(':') != colonIdx) {
        throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "computer stream url must specify an explicit port")
      }
      host = authority.substring(0, colonIdx)
      portRaw = authority.substring(colonIdx + 1)
      if (!isCanonicalTailnetHost(host)) {
        throw BotComputerStreamException(BotComputerStreamException.INSECURE_TRANSPORT, "computer stream host must be a Tailnet IP or .ts.net host")
      }
      val canonicalCheck = "wss://$host:$portRaw$STREAM_PATH"
      if (canonicalCheck != raw) {
        throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "non-canonical computer stream url")
      }
    }

    if (!PORT_PATTERN.matches(portRaw)) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "invalid port in computer stream url")
    }
    val port = portRaw.toIntOrNull()
    if (port == null || port !in 1..65535) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_URL, "port out of range in computer stream url")
    }

    return ParsedBotComputerStreamUrl(url = raw, host = host, port = port, path = STREAM_PATH)
  }

  private fun isCanonicalTailnetHost(host: String): Boolean {
    if (host.isEmpty() || host.length > 253) return false
    if (host != host.lowercase(Locale.ROOT)) return false
    if (host.startsWith(".") || host.endsWith(".")) return false
    if (host.contains('[') || host.contains(']') || host.contains(':')) return false
    if (!isTailnetHost(host)) return false

    val parts = host.split('.')
    if (parts.size == 4 && parts.all { it.all(Char::isDigit) }) {
      // Strict IPv4: no leading zeros, each octet 0..255, Tailnet CGNAT 100.64.0.0/10
      if (parts.any { !IPV4_OCTET_PATTERN.matches(it) }) return false
      val octets = parts.map { it.toIntOrNull() ?: return false }
      return octets.all { it in 0..255 } && octets[0] == 100 && octets[1] in 64..127
    }

    if (!host.endsWith(".ts.net") || parts.size < 3) return false
    return parts.all { DNS_LABEL_PATTERN.matches(it) }
  }

  fun validateSpkiPin(pin: String): String {
    if (!PIN_PATTERN.matches(pin)) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "invalid SPKI pin format")
    }
    return pin
  }

  fun validateSessionId(sessionId: String): String {
    if (!SESSION_ID_PATTERN.matches(sessionId)) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "invalid computer stream sessionId")
    }
    return sessionId
  }

  fun validateTicket(ticket: String): String {
    if (!TICKET_PATTERN.matches(ticket)) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "invalid computer stream ticket")
    }
    return ticket
  }

  fun validateBootstrapNonce(nonce: String): Boolean = BOOTSTRAP_NONCE_PATTERN.matches(nonce)

  fun isSingleUseBootstrapMatch(expectedNonce: ByteArray, providedNonce: String): Boolean {
    if (expectedNonce.isEmpty() || !validateBootstrapNonce(providedNonce)) return false
    return MessageDigest.isEqual(expectedNonce, providedNonce.toByteArray(Charsets.US_ASCII))
  }

  fun isAllowedLocalHostHeader(hostHeader: String?, localPort: Int): Boolean {
    if (localPort !in 1..65535 || hostHeader == null) return false
    return hostHeader.trim() == "127.0.0.1:$localPort"
  }

  fun isAllowedLocalPath(pathOnly: String): Boolean =
    pathOnly == "/" || pathOnly == AUTH_PATH || pathOnly == LOCAL_STREAM_PATH

  /**
   * Builds the upstream first-frame auth JSON natively.
   * Both [sessionId] and [ticket] are strictly regex-validated to ASCII safe characters
   * so JSON injection is impossible and the ticket never enters WebView JS.
   */
  fun buildUpstreamAuthFrame(sessionId: String, ticket: String): String {
    val validSession = validateSessionId(sessionId)
    val validTicket = validateTicket(ticket)
    return """{"t":"auth","sessionId":"$validSession","ticket":"$validTicket"}"""
  }

  /** Builds a safe low-FPS mode hint frame for headless inline thumbnail polling. */
  fun buildModeFpsFrame(fps: Int): String {
    val safeFps = fps.coerceIn(1, 30)
    return """{"t":"mode","fps":$safeFps}"""
  }

  /**
   * Parses the 17-byte big-endian video frame header `[1B 0x01][4B seq][8B tsMs][2B w][2B h][JPEG]`.
   * Returns `null` on truncated, oversized, non-video, or zero-dimension frames.
   */
  fun parseVideoFrameHeader(packet: ByteArray): ParsedBotComputerVideoFrameHeader? {
    if (packet.size <= VIDEO_FRAME_HEADER_BYTES || packet.size > MAX_UPSTREAM_FRAME_BYTES) return null
    if ((packet[0].toInt() and 0xFF) != VIDEO_FRAME_TYPE) return null
    val seq = ((packet[1].toLong() and 0xFFL) shl 24) or
      ((packet[2].toLong() and 0xFFL) shl 16) or
      ((packet[3].toLong() and 0xFFL) shl 8) or
      (packet[4].toLong() and 0xFFL)
    var tsBits = 0L
    for (i in 5 until 13) {
      tsBits = (tsBits shl 8) or (packet[i].toLong() and 0xFFL)
    }
    val timestampMs = java.lang.Double.longBitsToDouble(tsBits)
    if (!timestampMs.isFinite() || timestampMs < 0.0) return null
    val width = ((packet[13].toInt() and 0xFF) shl 8) or (packet[14].toInt() and 0xFF)
    val height = ((packet[15].toInt() and 0xFF) shl 8) or (packet[16].toInt() and 0xFF)
    if (width !in 1..16_384 || height !in 1..16_384) return null
    return ParsedBotComputerVideoFrameHeader(
      seq = seq,
      timestampMs = timestampMs,
      width = width,
      height = height,
      jpegOffset = VIDEO_FRAME_HEADER_BYTES,
      jpegLength = packet.size - VIDEO_FRAME_HEADER_BYTES,
    )
  }

  fun validateViewerHtml(html: String): String {
    val trimmed = html.trim()
    val bytes = trimmed.toByteArray(Charsets.UTF_8)
    if (bytes.isEmpty() || bytes.size > MAX_VIEWER_HTML_BYTES) {
      throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "invalid computer viewer HTML size")
    }
    return trimmed
  }

  fun buildContentSecurityPolicy(localPort: Int): String {
    require(localPort in 1..65535) { "invalid local port" }
    return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; connect-src ws://127.0.0.1:$localPort; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  }

  fun verifyLocalCookie(expectedCookie: ByteArray, headers: List<Pair<String, String>>): Boolean {
    if (expectedCookie.isEmpty()) return false
    for ((name, value) in headers) {
      if (!name.equals("cookie", ignoreCase = true)) continue
      for (part in value.split(';')) {
        val eq = part.indexOf('=')
        if (eq <= 0) continue
        val cookieName = part.substring(0, eq).trim()
        if (cookieName == COOKIE_NAME) {
          val cookieVal = part.substring(eq + 1).trim()
          if (MessageDigest.isEqual(expectedCookie, cookieVal.toByteArray(Charsets.US_ASCII))) {
            return true
          }
        }
      }
    }
    return false
  }

  /**
   * Validates an RFC 6455 WebSocket upgrade request and returns the client's `Sec-WebSocket-Key`,
   * or `null` if any required upgrade header is missing or malformed.
   */
  fun extractValidWebSocketKey(method: String, headers: List<Pair<String, String>>): String? {
    if (method != "GET") return null
    val hasUpgrade = headers.any {
      it.first.equals("upgrade", ignoreCase = true) && it.second.trim().equals("websocket", ignoreCase = true)
    }
    if (!hasUpgrade) return null
    val hasConnectionUpgrade = headers.any { header ->
      header.first.equals("connection", ignoreCase = true) &&
        header.second.split(',').any { token -> token.trim().equals("upgrade", ignoreCase = true) }
    }
    if (!hasConnectionUpgrade) return null
    val version = headers.firstOrNull { it.first.equals("sec-websocket-version", ignoreCase = true) }?.second?.trim()
    if (version != "13") return null
    val key = headers.firstOrNull { it.first.equals("sec-websocket-key", ignoreCase = true) }?.second?.trim()
      ?: return null
    return if (WS_KEY_PATTERN.matches(key)) key else null
  }

  /** Sanitizes a close status code for placement on the RFC 6455 wire. */
  fun sanitizeWireCloseCode(code: Int): Int {
    if (code !in 1000..4999) return 1011
    if (code == 1004 || code == 1005 || code == 1006 || code == 1015) return 1011
    return code
  }

  fun safeCloseReason(reason: String): String {
    val bytes = reason.toByteArray(Charsets.UTF_8)
    if (bytes.size <= MAX_CLOSE_REASON_BYTES) return reason
    var limit = reason.length
    while (limit > 0 && reason.substring(0, limit).toByteArray(Charsets.UTF_8).size > MAX_CLOSE_REASON_BYTES) {
      limit--
    }
    return reason.substring(0, limit)
  }
}
