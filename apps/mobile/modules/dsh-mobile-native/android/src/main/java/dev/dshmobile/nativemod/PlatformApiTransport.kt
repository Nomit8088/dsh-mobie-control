package dev.dshmobile.nativemod

import android.content.Context
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

/** One platform API response, tagged with the connection generation that produced it. */
internal data class PlatformApiResponse(
  val origin: String,
  val status: Int,
  val body: String,
  val connectionGeneration: Long,
)

/**
 * The App's independent platform HTTP client (phase C, item 16).
 *
 * Transport boundary (design §8):
 *  - a *separate* OkHttp stack from the bridge P1 pinned client: system-trusted CA store, OkHttp's
 *    DEFAULT hostname verifier, no SPKI pin, no bridge pairing credential;
 *  - connects to exactly one configured Serve origin over the embedded Tailnet SOCKS proxy
 *    ([TailnetSocketFactory]); MagicDNS names are resolved inside tsnet (synthetic [Dns] address),
 *    never by Android's resolver, while SNI keeps the original FQDN;
 *  - follows NO redirects and rejects any 3xx before the body is read;
 *  - trust endpoints carry no credential/cookie; credentials never leak to a second origin or log;
 *  - requests are fenced by [PlatformGenerationGate] before AND after the body, and the connection
 *    pool is torn down when the owning Tailnet generation retires.
 *
 * Pure decisions live in [PlatformTransportPolicy] (JVM-testable). This class is Android + OkHttp
 * only and is compiled by Gradle; behavioural proof on a device is A-04 / device-pending work.
 */
internal class PlatformApiTransport(
  context: Context,
  configuredOrigin: String,
  bootId: String,
) {
  private val appContext = context.applicationContext
  val origin: PlatformOrigin = PlatformTransportPolicy.parseOrigin(configuredOrigin)
  private val gate = PlatformGenerationGate(bootId)
  private val clients = PlatformApiClientCache { host -> CetusTailnet.get(appContext).route(host) }
  private val inFlight = HashMap<Int, okhttp3.Call>()
  private val inFlightLock = Any()

  init {
    // Tailnet stop/pause/retire cancels this client's requests and disposes its connection pool.
    CetusTailnet.get(appContext).addRetirementListener { clients.retire() }
  }

  val authenticatedHttps: Boolean = true

  fun currentGeneration(): PlatformGeneration = gate.current()

  fun bumpConnection() {
    gate.bumpConnection()
    clients.retire()
  }

  fun bumpTask() = gate.bumpTask()

  fun bumpAll() {
    gate.bumpAll()
    clients.retire()
  }

  /** Cancel every in-flight request (e.g. on logout, offline logout, or account switch). */
  fun cancelAll() = clients.retire()

  /**
   * Adopt the JS-owned boot/connection/task counters into the native fence so per-request generation
   * tags produced by the app client are accepted. Monotonic (never lowers); bootId must match this
   * transport instance's boot. This keeps the JS client as the single owner of the fencing triple
   * while the native side still guards against a late response after a bump/retire.
   */
  fun adoptGeneration(connectionGeneration: Long, taskGeneration: Long) {
    gate.adopt(connectionGeneration, taskGeneration)
  }

  /** Cancel one in-flight request by the caller's request id (native bridge `cancelPlatformRequest`). */
  fun cancel(requestId: Int) {
    val call = synchronized(inFlightLock) { inFlight.remove(requestId) }
    call?.cancel()
  }

  /**
   * Execute one request. [credentialToken] is a bearer access/refresh token or null. [extraHeaders]
   * carries proof/keyset headers (e.g. `x-platform-identity`, `x-platform-proof`) that must reach the
   * wire; they are validated by [PlatformTransportPolicy.planRequest] so no restricted header leaks.
   * [requestId], when given, registers the call for out-of-band cancellation. The caller must pass the
   * generation it captured *before* it started composing the request; a mismatch here or after the
   * response means the result must not be committed to the current account/connection.
   */
  fun request(
    path: String,
    method: String,
    body: String? = null,
    credentialToken: String? = null,
    extraHeaders: Map<String, String> = emptyMap(),
    generation: PlatformGeneration = gate.current(),
    timeoutMs: Long = PlatformTransportPolicy.DEFAULT_TIMEOUT_MS,
    requestId: Int? = null,
  ): PlatformApiResponse {
    if (!gate.accepts(generation)) {
      throw PlatformApiException(PlatformApiException.GENERATION_STALE, "stale platform generation before send")
    }
    val bodyBytes = body?.toByteArray(Charsets.UTF_8)
    PlatformTransportPolicy.planRequest(
      path = path,
      method = method,
      bodyByteLength = bodyBytes?.size ?: 0,
      generationIsCurrent = true,
      credentialPresent = credentialToken != null,
      extraHeaders = extraHeaders,
    )

    val url = origin.origin + path
    val client = clients.get(origin.host)
    val headers = PlatformTransportPolicy.buildHeaders(path, method, credentialToken != null, credentialToken, extraHeaders)
    val builder = Request.Builder().url(url)
    headers.forEach { (name, value) -> builder.header(name, value) }
    val upper = method.uppercase()
    val requestBody = if (upper == "POST") (body ?: "").toRequestBody("application/json".toMediaType()) else null
    builder.method(upper, requestBody)

    val call = client.okHttp.newCall(builder.build())
    call.timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS)
    if (requestId != null) {
      synchronized(inFlightLock) { inFlight[requestId] = call }
    }

    try {
      val response = try {
        call.execute()
      } catch (error: Throwable) {
        throw PlatformTransportPolicy.classifyFailure(error)
      }

      response.use { r ->
        if (!gate.accepts(generation) || !client.isCurrent()) {
          throw PlatformApiException(PlatformApiException.GENERATION_STALE, "platform connection retired mid-flight")
        }
        if (PlatformTransportPolicy.isRedirect(r.code)) {
          throw PlatformApiException(PlatformApiException.REDIRECT, "platform origin must not redirect (${r.code})")
        }
        val text = readCapped(r)
        return PlatformApiResponse(origin.origin, r.code, text, generation.connectionGeneration)
      }
    } finally {
      if (requestId != null) {
        synchronized(inFlightLock) { inFlight.remove(requestId) }
      }
    }
  }

  private fun readCapped(response: okhttp3.Response): String {
    val source = response.body?.source() ?: return ""
    val buffer = Buffer()
    var total = 0L
    while (true) {
      val read = source.read(buffer, 8_192L)
      if (read == -1L) break
      total += read
      if (total > PlatformTransportPolicy.MAX_BODY_BYTES) {
        throw PlatformApiException(PlatformApiException.RESPONSE_TOO_LARGE, "platform response too large")
      }
    }
    return buffer.readString(Charsets.UTF_8)
  }

  fun dispose() = clients.dispose()
}

/** One system-CA OkHttp client bound to one live [TailnetRoute] generation. */
private class PlatformApiClient(private val route: TailnetRoute) {
  fun isCurrent(): Boolean = route.isCurrent()

  val okHttp: OkHttpClient = OkHttpClient.Builder()
    // System CA store + OkHttp default hostname verifier = real PKI + hostname checking, unlike the
    // bridge's SPKI-pinned P1 client. Never trust-all, never skip hostname verification.
    .socketFactory(TailnetSocketFactory(route))
    .proxy(Proxy.NO_PROXY)
    .dns(object : Dns {
      // Carry the original FQDN to the SOCKS factory; tsnet resolves MagicDNS, Android does not.
      override fun lookup(hostname: String): List<InetAddress> =
        listOf(InetAddress.getByAddress(hostname, byteArrayOf(127, 0, 0, 1)))
    })
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .readTimeout(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .writeTimeout(WRITE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .build()

  fun dispose() {
    okHttp.dispatcher.cancelAll()
    okHttp.connectionPool.evictAll()
    okHttp.dispatcher.executorService.shutdown()
  }

  private companion object {
    const val CONNECT_TIMEOUT_SECONDS = 10L
    const val READ_TIMEOUT_SECONDS = 20L
    const val WRITE_TIMEOUT_SECONDS = 20L
  }
}

/** Pools never cross a native node generation; retirement cancels and disposes every client. */
private class PlatformApiClientCache(private val resolveRoute: (String) -> TailnetRoute?) {
  private data class Key(val generation: Long)
  private val clients = HashMap<Key, PlatformApiClient>()
  private val lock = Any()

  fun get(hostname: String): PlatformApiClient {
    val route = resolveRoute(hostname)
      ?: throw PlatformApiException(PlatformApiException.NETWORK, "platform origin is not on the embedded Tailnet")
    return synchronized(lock) {
      clients.getOrPut(Key(route.generation)) { PlatformApiClient(route) }
    }
  }

  fun retire() {
    val stale = synchronized(lock) {
      val copy = clients.toMap()
      clients.clear()
      copy
    }
    stale.values.forEach { it.dispose() }
  }

  fun dispose() = retire()
}
