package dev.dshmobile.nativemod

/**
 * Portable public-WSS policy for `/bot/v1` connections (ADR-1 / ADR-6).
 *
 * Deliberately free of Android and OkHttp types so it can be compiled and exercised
 * on a plain JVM (see [PublicWssPolicyTest]).
 *
 * Invariants enforced here:
 *  - only canonical `wss://<public-dns>[:port]<allowed-path>` URLs are accepted, where
 *    `<allowed-path>` is in [ALLOWED_PATHS] (`/bot/v1` or `/api/v1/app/events`) (rejects plaintext,
 *    IP literals, `.ts.net` and reserved local/internal suffixes, single-label hosts,
 *    userinfo, query, fragment, non-canonical `:443`, and any other path);
 *  - restricted HTTP/WebSocket headers (authorization, cookie, host, etc.) are forbidden;
 *  - inbound/outbound frames are bounded by [MAX_FRAME_BYTES] (256 KiB);
 *  - 3xx redirects are never followed and are rejected with [PublicWssException.REDIRECT];
 *  - every socket is bound to a [PlatformGeneration] checked against [PlatformGenerationGate].
 */
internal class PublicWssException(val code: String, message: String) : Exception(message) {
  companion object {
    const val INSECURE_TRANSPORT = "insecure-transport"
    const val INVALID_URL = "invalid-url"
    const val REDIRECT = "redirect"
    const val CREDENTIAL_LEAK = "credential-leak"
    const val FRAME_TOO_LARGE = "frame-too-large"
    const val UNEXPECTED_BINARY = "unexpected-binary"
    const val GENERATION_STALE = "generation-stale"
    const val INVALID_REQUEST = "invalid-request"
    const val NETWORK = "network"
  }
}

internal data class ParsedPublicWssUrl(
  val url: String,
  val host: String,
  val port: Int,
  val path: String,
)

internal object PublicWssPolicy {
  const val BOT_PROTOCOL_PATH = "/bot/v1"
  const val APP_EVENTS_PATH = "/api/v1/app/events"
  val ALLOWED_PATHS = setOf(BOT_PROTOCOL_PATH, APP_EVENTS_PATH)
  const val MAX_URL_LENGTH = 512
  const val MAX_FRAME_BYTES = 262_144 // 256 KiB, matches BOT_DEFAULT_LIMITS.maxFrameBytes
  const val MAX_CLOSE_REASON_BYTES = 123

  private val BLOCKED_SUFFIXES = listOf(
    ".localhost",
    ".local",
    ".internal",
    ".lan",
    ".home",
    ".arpa",
    ".ts.net",
    ".localdomain",
    ".corp",
    ".intranet",
    ".private",
  )

  private val CANONICAL_WSS = Regex("^wss://([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?(/[^?#\\\\]*)$")
  private val TEST_LOOPBACK = Regex("^ws://127\\.0\\.0\\.1:([1-9][0-9]{0,4})(/[^?#\\\\]*)$")
  private val DNS_LABEL = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
  private val PUBLIC_TLD = Regex("^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$")
  private val IPV4_LITERAL = Regex("^(?:\\d{1,3}\\.){3}\\d{1,3}$")
  private val HEADER_NAME = Regex("^[a-z0-9!#$%&'*+.^_`|~-]+$")

  private val FORBIDDEN_HEADERS = setOf(
    "authorization",
    "cookie",
    "set-cookie",
    "host",
    "origin",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-protocol",
  )

  fun isPublicDnsHostname(hostname: String): Boolean {
    if (hostname.isEmpty() || hostname.length > 253) return false
    if (hostname.startsWith(".") || hostname.endsWith(".")) return false
    if (hostname.contains(':') || hostname.startsWith("[") || hostname.endsWith("]")) return false
    val lower = hostname.lowercase()
    if (lower != hostname) return false
    if (IPV4_LITERAL.matches(lower)) return false
    if (lower == "localhost" || BLOCKED_SUFFIXES.any { lower.endsWith(it) }) return false
    val labels = lower.split('.')
    if (labels.size < 2) return false
    if (labels.any { !DNS_LABEL.matches(it) }) return false
    return PUBLIC_TLD.matches(labels.last())
  }

  /**
   * Strictly validates a public WSS URL (`/bot/v1` or `/api/v1/app/events`).
   * Mirrors `parseBotSocketUrl(value, "public-wss")` and `assertAppEventsWssRoute`.
   */
  fun parseUrl(raw: String, allowLoopback: Boolean = false): ParsedPublicWssUrl {
    if (raw.isEmpty() || raw.length > MAX_URL_LENGTH) {
      throw PublicWssException(PublicWssException.INVALID_URL, "invalid public wss url length")
    }
    if (raw.any { it.isWhitespace() || it.isISOControl() }) {
      throw PublicWssException(PublicWssException.INVALID_URL, "public wss url must not contain whitespace")
    }
    if (allowLoopback) {
      val loop = TEST_LOOPBACK.matchEntire(raw)
      if (loop != null) {
        val port = loop.groupValues[1].toIntOrNull()
        val loopPath = loop.groupValues[2]
        if (port != null && port in 1..65535 && loopPath in ALLOWED_PATHS) {
          return ParsedPublicWssUrl(raw, "127.0.0.1", port, loopPath)
        }
      }
    }
    if (!raw.startsWith("wss://")) {
      throw PublicWssException(PublicWssException.INSECURE_TRANSPORT, "public wss transport requires canonical wss://")
    }
    if (raw.contains('@') || raw.contains('?') || raw.contains('#') || raw.contains('\\')) {
      throw PublicWssException(PublicWssException.INVALID_URL, "public wss url must not contain userinfo, query, or fragment")
    }
    val match = CANONICAL_WSS.matchEntire(raw)
      ?: throw PublicWssException(PublicWssException.INVALID_URL, "public wss url must be canonical wss://<public-dns>[:port]<allowed-path>")
    val host = match.groupValues[1]
    val portRaw = match.groupValues[2]
    val path = match.groupValues[3]
    if (path !in ALLOWED_PATHS) {
      throw PublicWssException(PublicWssException.INVALID_URL, "public wss path is not allow-listed")
    }
    val port = if (portRaw.isEmpty()) {
      443
    } else {
      val parsed = portRaw.toIntOrNull()
        ?: throw PublicWssException(PublicWssException.INVALID_URL, "invalid port in public wss url")
      if (parsed !in 1..65535 || parsed == 443) {
        throw PublicWssException(PublicWssException.INVALID_URL, "non-canonical or out-of-range port in public wss url")
      }
      parsed
    }
    if (!isPublicDnsHostname(host)) {
      throw PublicWssException(PublicWssException.INSECURE_TRANSPORT, "public wss url requires a public DNS hostname")
    }
    return ParsedPublicWssUrl(raw, host, port, path)
  }

  fun validateHeaders(headers: Map<String, String>) {
    for ((rawName, value) in headers) {
      val name = rawName.lowercase()
      if (!HEADER_NAME.matches(name)) {
        throw PublicWssException(PublicWssException.INVALID_REQUEST, "invalid header name: $rawName")
      }
      if (name in FORBIDDEN_HEADERS) {
        throw PublicWssException(PublicWssException.CREDENTIAL_LEAK, "caller must not set restricted header $rawName")
      }
      if (value.contains('\r') || value.contains('\n') || value.contains('\u0000')) {
        throw PublicWssException(PublicWssException.INVALID_REQUEST, "invalid header value for $rawName")
      }
    }
  }

  fun utf8Length(text: String): Int = text.toByteArray(Charsets.UTF_8).size

  fun validateFrame(text: String, maxBytes: Int = MAX_FRAME_BYTES) {
    if (utf8Length(text) > maxBytes) {
      throw PublicWssException(PublicWssException.FRAME_TOO_LARGE, "bot frame exceeds maximum byte limit")
    }
  }

  fun isRedirect(status: Int): Boolean = status in 300..399

  /** Only an unambiguous network failure can wake a Bot reconnect on a network change. */
  fun failureCode(error: Throwable, status: Int?): String = when {
    error is javax.net.ssl.SSLException || error is java.security.cert.CertificateException -> "ERR_BOT_TLS"
    status != null && isRedirect(status) -> PublicWssException.REDIRECT
    status == 404 -> "ERR_BOT_ENDPOINT_NOT_FOUND"
    status == 503 -> "ERR_BOT_UNAVAILABLE"
    status != null || error is java.net.ProtocolException -> "ERR_BOT_UPGRADE_REJECTED"
    error is java.net.SocketException || error is java.net.SocketTimeoutException ||
      error is java.net.UnknownHostException || error is java.io.EOFException -> "ERR_BOT_NETWORK"
    else -> PublicWssException.NETWORK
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
