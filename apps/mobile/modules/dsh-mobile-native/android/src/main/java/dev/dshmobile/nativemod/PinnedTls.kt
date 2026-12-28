/**
 * Per-pin TLS trust for the P1 LAN path.
 *
 * Docs/protocol.md §2.1 and §3.3.1: the phone connects to the bridge's self-signed
 * certificate and the only trust anchor is `fp = base64url(sha256(SPKI DER))` from the QR /
 * binding certificate. There is deliberately no global "trust all" configuration here:
 * every pinned client owns its own [PinnedTrustManager] bound to exactly one expected pin,
 * and the check throws during the TLS handshake, before any HTTP request or WebSocket
 * upgrade byte is written.
 *
 * Hostname verification is intentionally disabled (protocol §2.1: identity is fixed by the
 * TLS SPKI pin plus the host Ed25519 key / `hostProof`, not by the certificate hostname,
 * because the bridge listens on a LAN IP that can change). This is NOT a trust-all mode:
 * the peer certificate public key still has to equal the pin.
 */
package dev.dshmobile.nativemod

import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/** Thrown when the peer certificate SPKI does not equal the pin exactly (protocol §3.6). */
internal class TlsPinMismatchException(
  val expectedSpkiB64: String,
  val actualSpkiB64: String
) : SSLPeerUnverifiedException("TLS SPKI pin mismatch: expected $expectedSpkiB64, got $actualSpkiB64")

internal class PinnedTrustManager(expectedSpkiB64: String) : X509TrustManager {
  private val expectedPinBytes = expectedSpkiB64.toByteArray(Charsets.US_ASCII)

  // Some OkHttp platform chain cleaners omit a pinned self-signed leaf from Handshake.
  // Retain only a peer value that actually passed checkServerTrusted, never an assumed pin.
  @Volatile
  var verifiedPeerSpkiB64: String? = null
    private set

  /**
   * Last mismatch observed by this client, used to turn OkHttp's wrapped SSL errors back into
   * `ERR_TLS_PIN_MISMATCH` with the observed SPKI (the protocol client must never downgrade).
   */
  @Volatile
  var lastMismatch: TlsPinMismatchException? = null
    private set

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    throw CertificateException("dsh-mobile pinned transport does not accept client certificates")
  }

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    val leaf = chain?.firstOrNull() ?: throw CertificateException("empty peer certificate chain")
    val spkiDer = leaf.publicKey?.encoded
      ?: throw CertificateException("peer certificate has no public key")
    checkPeerSpki(spkiDer)
  }

  internal fun checkPeerSpki(spkiDer: ByteArray) {
    val actualSpkiB64 = Base64Url.sha256Base64Url(spkiDer)
    // Constant-time compare; the expected pin is a public value but this keeps the check uniform.
    if (!MessageDigest.isEqual(expectedPinBytes, actualSpkiB64.toByteArray(Charsets.US_ASCII))) {
      val mismatch = TlsPinMismatchException(String(expectedPinBytes, Charsets.US_ASCII), actualSpkiB64)
      lastMismatch = mismatch
      throw mismatch
    }
    verifiedPeerSpkiB64 = actualSpkiB64
    // No PKI chain validation on purpose: the certificate is self-signed and only the SPKI pin
    // anchors TLS trust (protocol §2.1). Host identity is established separately by the binding
    // certificate (`hostPubKey`) and the signed `hostProof` in the challenge.
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

  fun consumeMismatch(): TlsPinMismatchException? {
    val mismatch = lastMismatch
    lastMismatch = null
    return mismatch
  }
}

/**
 * One OkHttp client bound to one expected SPKI pin.
 *
 * The trust manager depends on the expected pin, so a single global OkHttpClient cannot be
 * reused across hosts; [PinnedClientCache] keeps one client per pin instead (P1: one host at a
 * time, so normally exactly one entry).
 */
internal class PinnedClient(expectedSpkiB64: String, private val route: TailnetRoute? = null) {
  val usesTailnet: Boolean get() = route != null
  fun isCurrent(): Boolean = route?.isCurrent?.invoke() ?: true
  private val trustManager = PinnedTrustManager(expectedSpkiB64)
  private val sslSocketFactory: SSLSocketFactory = SSLContext.getInstance("TLS").apply {
    init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
  }.socketFactory

  val httpClient: OkHttpClient = OkHttpClient.Builder()
    .sslSocketFactory(sslSocketFactory, trustManager)
    // See the file header: host identity = SPKI pin + host Ed25519 proof (protocol §2.1/§3.3.1).
    .hostnameVerifier { _, _ -> true }
    // Never follow redirects. The pin is checked for the connection we opened, so a
    // 3xx would either replay the request against a host that was never validated
    // (HTTPS -> HTTP downgrade where cleartext is permitted) or silently turn a
    // POST/claim into a GET without its body. A redirect is a protocol violation on
    // this hop and is surfaced as an error by PinnedTransport.
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .readTimeout(HTTP_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .writeTimeout(HTTP_WRITE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .apply {
      if (route != null) {
        socketFactory(TailnetSocketFactory(route))
        proxy(java.net.Proxy.NO_PROXY)
        // A synthetic address carries the original hostname to our socket factory.
        // Resolution happens inside tsnet, never through the Android system resolver.
        dns(object : okhttp3.Dns {
          override fun lookup(hostname: String): List<java.net.InetAddress> =
            listOf(java.net.InetAddress.getByAddress(hostname, byteArrayOf(127, 0, 0, 1)))
        })
      }
    }
    .build()

  /** WebSockets have no read timeout: liveness is the application-level JSON ping (§2.5). */
  val webSocketClient: OkHttpClient = httpClient.newBuilder()
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .build()

  fun verifiedPeerSpkiB64(): String? = trustManager.verifiedPeerSpkiB64

  fun consumePinMismatch(): TlsPinMismatchException? = trustManager.consumeMismatch()

  /**
   * Opens a raw SPKI-pinned TLS socket over the active Tailnet route (for WebSocket tunneling).
   * The TLS handshake (and [PinnedTrustManager.checkServerTrusted]) completes before returning.
   */
  fun openPinnedSocket(host: String, port: Int, timeoutMs: Int = 10_000): javax.net.ssl.SSLSocket {
    if (!isCurrent()) throw PinnedTransportException("ERR_REQUEST_CANCELLED", "网络连接已更新")
    val rawSocket = if (route != null) {
      TailnetSocketFactory(route).createSocket()
    } else {
      java.net.Socket()
    }
    var tlsSocket: javax.net.ssl.SSLSocket? = null
    try {
      rawSocket.soTimeout = timeoutMs
      rawSocket.connect(java.net.InetSocketAddress.createUnresolved(host, port), timeoutMs)
      val wrapped = sslSocketFactory.createSocket(rawSocket, host, port, true) as javax.net.ssl.SSLSocket
      tlsSocket = wrapped
      wrapped.soTimeout = timeoutMs
      wrapped.startHandshake()
      if (!isCurrent()) {
        throw PinnedTransportException("ERR_REQUEST_CANCELLED", "网络连接已更新")
      }
      wrapped.soTimeout = 0
      return wrapped
    } catch (error: Throwable) {
      runCatching { tlsSocket?.close() }
      runCatching { rawSocket.close() }
      throw error
    }
  }

  fun dispose() {
    httpClient.dispatcher.cancelAll()
    webSocketClient.dispatcher.cancelAll()
    httpClient.connectionPool.evictAll()
    httpClient.dispatcher.executorService.shutdown()
  }

  private companion object {
    const val CONNECT_TIMEOUT_SECONDS = 10L
    const val HTTP_READ_TIMEOUT_SECONDS = 20L
    const val HTTP_WRITE_TIMEOUT_SECONDS = 20L
  }
}

/** Pools never cross a system/tailnet route or a native node generation. */
internal class PinnedClientCache(private val resolveRoute: (String) -> TailnetRoute? = { null }) {
  private data class Key(val pin: String, val generation: Long?)
  private val clients = HashMap<Key, PinnedClient>()
  private val lock = Any()

  fun get(expectedSpkiB64: String, hostname: String = ""): PinnedClient {
    // Resolve before taking the cache lock: node retirement takes the locks in the other order.
    val route = resolveRoute(hostname)
    return synchronized(lock) {
      val key = Key(expectedSpkiB64, route?.generation)
      clients.getOrPut(key) { PinnedClient(expectedSpkiB64, route) }
    }
  }

  fun retireTailnet() {
    synchronized(lock) {
      val stale = clients.filterKeys { it.generation != null }
      stale.forEach { (key, client) -> clients.remove(key); client.dispose() }
    }
  }

  fun dispose() {
    synchronized(lock) {
      clients.values.forEach { it.dispose() }
      clients.clear()
    }
  }
}
