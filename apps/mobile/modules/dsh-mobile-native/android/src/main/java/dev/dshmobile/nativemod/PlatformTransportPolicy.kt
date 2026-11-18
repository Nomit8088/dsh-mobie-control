package dev.dshmobile.nativemod

import java.net.URI

/**
 * Portable platform-transport policy (phase C, item 16).
 *
 * This object carries every decision the Android platform API client must make *before* a socket
 * is opened or a byte leaves the process. It is deliberately free of Android/OkHttp types so it can
 * be compiled and exercised on a plain JVM (see [PlatformTransportPolicyTest] and
 * `scripts/test-platform.ps1`).
 *
 * Invariants enforced here (design §8 platform-independent network boundary):
 *  - exactly ONE configured origin, HTTPS only, a real DNS FQDN (no IP literals, no single label,
 *    no userinfo/query/fragment/non-root path);
 *  - every redirect (including same-origin and 3xx with a body) is a configuration error, handled
 *    before the body is read — never followed, never replays credentials to Location;
 *  - the two trust endpoints (`/api/v1/trust/keys`, `/api/v1/trust/time`) must NEVER carry a bearer
 *    credential or cookie, and callers cannot smuggle an authorization/cookie/host header;
 *  - each request is fenced by a boot/connection/task generation so a late response that resolves
 *    after a tailnet restart, network switch or account switch cannot be committed to the current
 *    account/connection.
 *
 * What this file does NOT prove (A-04 / device): real system-CA chain validation, SNI + hostname
 * verification against the Serve certificate, MagicDNS resolution inside the embedded Tailnet, and
 * lockscreen/cold-start behaviour. Those live in [PlatformApiTransport].
 */
internal class PlatformApiException(val code: String, message: String) : Exception(message) {
  companion object {
    const val ORIGIN_MISMATCH = "origin-mismatch"
    const val INSECURE_TRANSPORT = "insecure-transport"
    const val REDIRECT = "redirect"
    const val CREDENTIAL_LEAK = "credential-leak"
    const val INVALID_REQUEST = "invalid-request"
    const val TIMEOUT = "timeout"
    const val CANCELLED = "cancelled"
    const val NETWORK = "network"
    const val RESPONSE_TOO_LARGE = "response-too-large"
    const val GENERATION_STALE = "generation-stale"
  }
}

/** A validated, normalised platform origin. [origin] omits a redundant :443. */
internal data class PlatformOrigin(val origin: String, val host: String, val port: Int)

/** Immutable boot/connection/task fencing triple. */
internal data class PlatformGeneration(
  val bootId: String,
  val connectionGeneration: Long,
  val taskGeneration: Long,
) {
  fun matches(other: PlatformGeneration): Boolean =
    bootId == other.bootId &&
      connectionGeneration == other.connectionGeneration &&
      taskGeneration == other.taskGeneration

  companion object {
    fun create(bootId: String, connectionGeneration: Long = 0L, taskGeneration: Long = 0L): PlatformGeneration {
      require(bootId.isNotEmpty() && bootId.length <= 128) { "invalid platform generation bootId" }
      require(connectionGeneration >= 0 && taskGeneration >= 0) { "invalid platform generation counters" }
      return PlatformGeneration(bootId, connectionGeneration, taskGeneration)
    }
  }
}

/** Mutable current generation owned by one transport instance. */
internal class PlatformGenerationGate(private val bootId: String) {
  @Volatile private var connectionGeneration = 0L
  @Volatile private var taskGeneration = 0L

  fun current(): PlatformGeneration = PlatformGeneration(bootId, connectionGeneration, taskGeneration)

  fun bumpConnection() {
    synchronized(this) { connectionGeneration += 1 }
  }

  fun bumpTask() {
    synchronized(this) { taskGeneration += 1 }
  }

  fun bumpAll() {
    synchronized(this) {
      connectionGeneration += 1
      taskGeneration += 1
    }
  }

  /**
   * Adopt JS-owned counters into the native fence. Monotonic by design: a late/stale generation
   * can never LOWER the fence, so a delayed request from an older connection/task cannot resurrect.
   */
  fun adopt(connectionGeneration: Long, taskGeneration: Long) {
    require(connectionGeneration >= 0 && taskGeneration >= 0) { "invalid platform generation counters" }
    synchronized(this) {
      if (connectionGeneration >= this.connectionGeneration) this.connectionGeneration = connectionGeneration
      if (taskGeneration >= this.taskGeneration) this.taskGeneration = taskGeneration
    }
  }

  fun accepts(candidate: PlatformGeneration): Boolean =
    candidate.bootId == bootId &&
      candidate.connectionGeneration == connectionGeneration &&
      candidate.taskGeneration == taskGeneration
}

internal object PlatformTransportPolicy {
  const val MAX_BODY_BYTES = 65_536
  const val DEFAULT_TIMEOUT_MS = 15_000L
  const val TRUST_KEYS_PATH = "/api/v1/trust/keys"
  const val TRUST_TIME_PATH = "/api/v1/trust/time"
  val TRUST_PATHS: Set<String> = setOf(TRUST_KEYS_PATH, TRUST_TIME_PATH)

  private val PATH_PATTERN = Regex("^/api/v1/[A-Za-z0-9/_.~-]+$")
  private val DNS_FQDN = Regex("^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$")
  private val IPV4 = Regex("^\\d{1,3}(?:\\.\\d{1,3}){3}$")
  private val FORBIDDEN_HEADERS = setOf(
    "authorization", "cookie", "set-cookie", "host", "content-length", "transfer-encoding", "connection",
  )

  fun isTrustPath(path: String): Boolean = path in TRUST_PATHS

  fun isRedirect(status: Int): Boolean = status in 300..399

  fun utf8Length(text: String): Int = text.toByteArray(Charsets.UTF_8).size

  private fun isLoopbackHost(host: String): Boolean =
    host == "localhost" || host == "::1" || host == "[::1]" || host.startsWith("127.")

  private fun isIpLiteral(host: String): Boolean =
    host.contains(':') || IPV4.matches(host)

  /**
   * Parse and normalise a configured platform origin. Common default port 443 is dropped from the
   * serialized [PlatformOrigin.origin]; loopback is only accepted with [allowLoopback] for tests.
   */
  fun parseOrigin(raw: String, allowLoopback: Boolean = false): PlatformOrigin {
    val trimmed = raw.trim()
    if (trimmed.isEmpty() || trimmed.contains('@')) throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "invalid platform origin")
    val uri = try {
      URI(trimmed)
    } catch (_: Throwable) {
      throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "invalid platform origin")
    }
    val scheme = uri.scheme?.lowercase()
      ?: throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "invalid platform origin scheme")
    if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
      throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "platform origin must not carry userinfo/query/fragment")
    }
    val path = uri.rawPath ?: ""
    if (path.isNotEmpty() && path != "/") {
      throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "platform origin must not carry a path")
    }
    val rawHost = uri.host?.lowercase()
      ?: throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "invalid platform origin host")
    val host = rawHost.trimEnd('.')
    if (host.isEmpty()) throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "invalid platform origin host")

    val loopback = isLoopbackHost(host)
    when (scheme) {
      "https" -> Unit
      "http" -> if (!(loopback && allowLoopback)) {
        throw PlatformApiException(PlatformApiException.INSECURE_TRANSPORT, "platform transport requires https")
      }
      else -> throw PlatformApiException(PlatformApiException.INSECURE_TRANSPORT, "platform transport requires https")
    }
    if (loopback) {
      if (!allowLoopback) throw PlatformApiException(PlatformApiException.INSECURE_TRANSPORT, "loopback platform origin is test-only")
    } else {
      if (isIpLiteral(host) || !DNS_FQDN.matches(host)) {
        throw PlatformApiException(PlatformApiException.INSECURE_TRANSPORT, "platform origin must be a DNS FQDN")
      }
    }

    val port = uri.port
    if (!loopback && port != -1 && port != 443) {
      throw PlatformApiException(PlatformApiException.ORIGIN_MISMATCH, "platform origin must use the default https port")
    }
    val effectivePort = if (port == -1) (if (scheme == "http") 80 else 443) else port
    val includePort = loopback && port != -1
    val origin = if (includePort) "$scheme://$host:$effectivePort" else "$scheme://$host"
    return PlatformOrigin(origin, host, effectivePort)
  }

  fun originsEqual(a: String, b: String): Boolean = try {
    parseOrigin(a, allowLoopback = true) == parseOrigin(b, allowLoopback = true)
  } catch (_: Throwable) {
    false
  }

  /**
   * Validate one request against the policy. Throws [PlatformApiException] on the first violation;
   * order mirrors the TypeScript contract so Node and Android reject identically.
   */
  fun planRequest(
    path: String,
    method: String,
    bodyByteLength: Int,
    generationIsCurrent: Boolean,
    credentialPresent: Boolean,
    headerNames: Collection<String> = emptyList(),
    extraHeaders: Map<String, String> = emptyMap(),
  ) {
    if (!PATH_PATTERN.matches(path)) {
      throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "platform path must be /api/v1/*")
    }
    val upper = method.uppercase()
    if (upper != "GET" && upper != "POST") {
      throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "platform method must be GET or POST")
    }
    if (upper == "GET" && bodyByteLength != 0) {
      throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "GET must not carry a body")
    }
    if (bodyByteLength > MAX_BODY_BYTES) {
      throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "platform body too large")
    }
    for (name in headerNames + extraHeaders.keys) {
      if (name.lowercase() in FORBIDDEN_HEADERS) {
        throw PlatformApiException(PlatformApiException.CREDENTIAL_LEAK, "caller must not set restricted header $name")
      }
    }
    if (isTrustPath(path) && credentialPresent) {
      throw PlatformApiException(PlatformApiException.CREDENTIAL_LEAK, "trust endpoints must not carry a credential")
    }
    if (!generationIsCurrent) {
      throw PlatformApiException(PlatformApiException.GENERATION_STALE, "platform request generation is stale")
    }
  }

  /**
   * Build the outbound header map. A credential becomes `Authorization: Bearer`; never a cookie.
   * [extraHeaders] (e.g. `x-platform-identity` / `x-platform-proof` proof headers) are forwarded
   * verbatim after the reserved headers, but callers can never inject a restricted header because
   * [planRequest] rejects those names first.
   */
  fun buildHeaders(
    path: String,
    method: String,
    credentialPresent: Boolean,
    token: String?,
    extraHeaders: Map<String, String> = emptyMap(),
  ): LinkedHashMap<String, String> {
    val headers = LinkedHashMap<String, String>()
    headers["accept"] = "application/json"
    if (method.uppercase() == "POST") headers["content-type"] = "application/json"
    if (credentialPresent) {
      if (token.isNullOrEmpty()) throw PlatformApiException(PlatformApiException.CREDENTIAL_LEAK, "bearer credential has no token")
      headers["authorization"] = "Bearer $token"
    }
    for ((name, value) in extraHeaders) {
      val key = name.lowercase()
      if (key in FORBIDDEN_HEADERS) {
        throw PlatformApiException(PlatformApiException.CREDENTIAL_LEAK, "caller must not set restricted header $name")
      }
      headers[key] = value
    }
    return headers
  }

  /** Map a low-level failure onto a stable transport error code. */
  fun classifyFailure(error: Throwable): PlatformApiException = when (error) {
    is PlatformApiException -> error
    is java.net.SocketTimeoutException -> PlatformApiException(PlatformApiException.TIMEOUT, "platform request timed out")
    is java.io.InterruptedIOException -> PlatformApiException(PlatformApiException.CANCELLED, "platform request cancelled")
    else -> PlatformApiException(PlatformApiException.NETWORK, "platform network failure")
  }
}
