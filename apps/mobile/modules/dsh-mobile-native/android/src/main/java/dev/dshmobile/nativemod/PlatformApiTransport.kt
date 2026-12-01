package dev.dshmobile.nativemod

import java.util.concurrent.TimeUnit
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

/** System DNS, HTTPS trust store and hostname verifier for the public Gateway. */
internal fun createPlatformHttpsClient(): OkHttpClient = OkHttpClient.Builder()
  .followRedirects(false)
  .followSslRedirects(false)
  .connectTimeout(10, TimeUnit.SECONDS)
  .readTimeout(20, TimeUnit.SECONDS)
  .writeTimeout(20, TimeUnit.SECONDS)
  .build()

internal class PlatformApiTransport(configuredOrigin: String, bootId: String) {
  val origin: PlatformOrigin = PlatformTransportPolicy.parseOrigin(configuredOrigin)
  private val gate = PlatformGenerationGate(bootId)
  internal val generationGate: PlatformGenerationGate get() = gate
  private val client = createPlatformHttpsClient()
  @Volatile private var disposed = false
  private val inFlight = HashMap<Int, okhttp3.Call>()
  private val inFlightLock = Any()

  val authenticatedHttps: Boolean = true

  fun currentGeneration(): PlatformGeneration = gate.current()

  fun bumpConnection() {
    gate.bumpConnection()
    cancelAll()
  }

  fun bumpTask() = gate.bumpTask()

  fun bumpAll() {
    gate.bumpAll()
    cancelAll()
  }

  /** Cancel every in-flight request (e.g. on logout, offline logout, or account switch). */
  fun cancelAll() {
    synchronized(inFlightLock) { inFlight.values.forEach { it.cancel() } }
    client.dispatcher.cancelAll()
    client.connectionPool.evictAll()
  }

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
    val headers = PlatformTransportPolicy.buildHeaders(path, method, credentialToken != null, credentialToken, extraHeaders)
    val builder = Request.Builder().url(url)
    headers.forEach { (name, value) -> builder.header(name, value) }
    val upper = method.uppercase()
    val requestBody = if (upper == "POST") (body ?: "").toRequestBody("application/json".toMediaType()) else null
    builder.method(upper, requestBody)

    val call = client.newCall(builder.build())
    call.timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS)
    synchronized(inFlightLock) {
      if (disposed || !gate.accepts(generation)) {
        throw PlatformApiException(PlatformApiException.GENERATION_STALE, "platform connection retired before dispatch")
      }
      if (requestId != null) inFlight[requestId] = call
    }

    try {
      val response = try {
        call.execute()
      } catch (error: Throwable) {
        throw PlatformTransportPolicy.classifyFailure(error)
      }

      response.use { r ->
        if (!gate.accepts(generation) || disposed) {
          throw PlatformApiException(PlatformApiException.GENERATION_STALE, "platform connection retired mid-flight")
        }
        if (PlatformTransportPolicy.isRedirect(r.code)) {
          throw PlatformApiException(PlatformApiException.REDIRECT, "platform origin must not redirect (${r.code})")
        }
        val text = readCapped(r)
        if (disposed || !gate.accepts(generation)) {
          throw PlatformApiException(PlatformApiException.GENERATION_STALE, "platform connection retired during response")
        }
        return PlatformApiResponse(origin.origin, r.code, text, generation.connectionGeneration)
      }
    } finally {
      if (requestId != null) {
        synchronized(inFlightLock) { inFlight.remove(requestId) }
      }
    }
  }

  fun dispose() {
    disposed = true
    cancelAll()
    client.dispatcher.executorService.shutdown()
  }
}

internal fun readCapped(response: okhttp3.Response): String {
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
