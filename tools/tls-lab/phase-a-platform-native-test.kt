package dev.dshmobile.nativemod

import java.io.Closeable
import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.math.BigInteger
import java.net.InetAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.Date
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.ExtendedSSLSession
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.BasicConstraints
import org.bouncycastle.asn1.x509.ExtendedKeyUsage
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.asn1.x509.KeyPurposeId
import org.bouncycastle.asn1.x509.KeyUsage
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder

private const val HOST = "platform.phase-a.test-only.ts.net"
private const val OTHER = "other.phase-a.test-only.ts.net"
private const val AUTH = "Bearer phase-a-FAKE-access"
private const val COOKIE = "phase_a=FAKE_NOT_A_SESSION"
private const val BODY = "{\"refreshToken\":\"phase-a-FAKE-refresh\"}"
private fun startDaemon(work: () -> Unit) = Thread(work, "phase-a-native-lab").apply { isDaemon = true; start() }
private fun CountDownLatch.bounded() { check(await(5, TimeUnit.SECONDS)) { "fixture timeout" } }
private fun <T> CompletableFuture<T>.bounded(): T = get(5, TimeUnit.SECONDS)
private class LabFailure(val code: String) : IOException(code)

/** PROTOTYPE ONLY. No Expo export, App bootstrap or real node resolver exists here. */
private class PlatformPrototype(
  private val origin: String,
  private val route: TailnetRoute,
  labRoot: X509Certificate? = null,
  allowLabPort: Boolean = false,
) : Closeable {
  private val lock = Any()
  private var active = true
  private val calls = mutableSetOf<Call>()
  val generation: Long = route.generation
  val client: OkHttpClient
  init {
    val url = origin.toHttpUrl()
    require(url.scheme == "https" && url.host.endsWith(".ts.net") && url.encodedPath == "/" && url.query == null)
    require(url.username.isEmpty() && url.password.isEmpty() && url.fragment == null)
    require(allowLabPort || url.port == 443)
    val builder = OkHttpClient.Builder()
      .socketFactory(TailnetSocketFactory(route))
      .proxy(Proxy.NO_PROXY)
      // The address is synthetic only; TailnetSocketFactory sends its preserved host to SOCKS.
      .dns(object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
          if (hostname != url.host) throw LabFailure("ORIGIN_REJECTED")
          return listOf(InetAddress.getByAddress(hostname, byteArrayOf(0, 0, 0, 0)))
        }
      })
      .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
      .cookieJar(CookieJar.NO_COOKIES)
      .connectionPool(ConnectionPool(1, 1, TimeUnit.MINUTES))
      .protocols(listOf(Protocol.HTTP_1_1))
      .connectTimeout(3, TimeUnit.SECONDS).readTimeout(3, TimeUnit.SECONDS).callTimeout(4, TimeUnit.SECONDS)
    // Null takes untouched OkHttp/JVM system trust. Injection is limited to this test client;
    // the default PKIX manager still checks chain, CA, key usage and certificate validity.
    if (labRoot != null) {
      val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null); setCertificateEntry("lab-root", labRoot) }
      val tm = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        .trustManagers.filterIsInstance<X509TrustManager>().single()
      val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), null) }
      builder.sslSocketFactory(context.socketFactory, tm)
    }
    client = builder.build()
    check(client.hostnameVerifier === OkHttpClient().hostnameVerifier)
    check(client.certificatePinner.pins.isEmpty())
  }
  fun prepare(input: String, credentials: Boolean = true): Call = synchronized(lock) {
    if (!active || !route.isCurrent()) throw LabFailure("GENERATION_RETIRED")
    val raw = URI(input)
    if (raw.scheme != "https") throw LabFailure("SCHEME_REJECTED")
    if (raw.rawUserInfo != null || raw.rawFragment != null) throw LabFailure("URL_REJECTED")
    val expected = origin.toHttpUrl()
    val url = input.toHttpUrl()
    if (url.host != expected.host || url.port != expected.port) throw LabFailure("ORIGIN_REJECTED")
    val path = raw.rawPath ?: ""
    if (!path.startsWith("/api/v1/") || Regex("(?i)%2f|%5c|%2e|\\\\").containsMatchIn(path) || path.split('/').any { it == "." || it == ".." }) {
      throw LabFailure("PATH_REJECTED")
    }
    // Credentials are assembled only after the complete destination guard.
    val request = Request.Builder().url(url).apply {
      if (credentials) {
        header("Authorization", AUTH); header("Cookie", COOKIE)
        post(BODY.toRequestBody("application/json".toMediaType()))
      }
    }.build()
    client.newCall(request).also { calls.add(it) }
  }
  fun execute(call: Call): Int {
    try {
      synchronized(lock) {
        if (!active || !route.isCurrent() || call !in calls) { call.cancel(); throw LabFailure("GENERATION_RETIRED") }
      }
      call.execute().use { response ->
        synchronized(lock) {
          if (!active || !route.isCurrent() || call.isCanceled()) throw LabFailure("GENERATION_RETIRED")
          if (response.code in 300..399) throw LabFailure("REDIRECT_REJECTED")
          return response.code
        }
      }
    } finally { synchronized(lock) { calls.remove(call) } }
  }
  fun request(path: String, credentials: Boolean = true) = execute(prepare(origin + path, credentials))
  fun retire() = synchronized(lock) {
    active = false
    calls.forEach { it.cancel() }
    client.dispatcher.cancelAll()
    client.connectionPool.evictAll()
  }
  override fun close() { retire(); client.dispatcher.executorService.shutdownNow() }
}

private data class Identity(val keys: KeyPair, val cert: X509Certificate)
private fun identity(host: String, issuer: Identity? = null, expired: Boolean = false): Identity {
  val keys = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
  val now = System.currentTimeMillis()
  val subject = X500Name("CN=$host")
  val signer = issuer?.keys ?: keys
  val cert = JcaX509v3CertificateBuilder(
    issuer?.let { X500Name(it.cert.subjectX500Principal.name) } ?: subject,
    BigInteger(120, java.security.SecureRandom()), Date(now - 2 * 86400000L),
    Date(now + if (expired) -86400000L else 30 * 86400000L), subject, keys.public,
  ).apply {
    addExtension(Extension.basicConstraints, true, BasicConstraints(issuer == null))
    addExtension(Extension.keyUsage, true, KeyUsage(if (issuer == null) KeyUsage.keyCertSign or KeyUsage.cRLSign else KeyUsage.digitalSignature))
    if (issuer != null) {
      addExtension(Extension.extendedKeyUsage, false, ExtendedKeyUsage(KeyPurposeId.id_kp_serverAuth))
      addExtension(Extension.subjectAlternativeName, false, GeneralNames(GeneralName(GeneralName.dNSName, host)))
    }
  }.build(JcaContentSignerBuilder("SHA256withECDSA").build(signer.private))
  return Identity(keys, JcaX509CertificateConverter().getCertificate(cert))
}

private data class Message(val line: String, val headers: Map<String, String>, val body: String)
private fun readMessage(input: InputStream): Message {
  val bytes = ArrayList<Byte>()
  while (true) {
    val next = input.read(); if (next < 0) throw IOException("peer closed")
    bytes.add(next.toByte()); check(bytes.size <= 32768)
    if (bytes.size >= 4 && bytes.takeLast(4) == listOf<Byte>(13, 10, 13, 10)) break
  }
  val lines = bytes.toByteArray().toString(Charsets.US_ASCII).split("\r\n")
  val headers = lines.drop(1).filter { it.contains(':') }.associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
  val length = headers["content-length"]?.toInt() ?: 0; check(length in 0..32768)
  val body = input.readNBytes(length); check(body.size == length)
  return Message(lines.first(), headers, body.toString(Charsets.UTF_8))
}
private fun reply(socket: SSLSocket, code: Int = 200, location: String? = null) {
  val header = "HTTP/1.1 $code lab\r\nContent-Length: 2\r\nConnection: close\r\n" +
    (location?.let { "Location: $it\r\n" } ?: "") + "\r\nok"
  socket.outputStream.write(header.toByteArray(Charsets.US_ASCII)); socket.outputStream.flush()
}
private class TlsPeer(identity: Identity, issuer: Identity, val handler: (SSLSocket, Message) -> Unit = { s, _ -> reply(s) }) : Closeable {
  private val password = "FAKE-test-only".toCharArray()
  private val store = KeyStore.getInstance("PKCS12").apply {
    load(null); setKeyEntry("leaf", identity.keys.private, password, arrayOf(identity.cert, issuer.cert))
  }
  private val context = SSLContext.getInstance("TLS").apply {
    val km = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, password) }
    init(km.keyManagers, null, null)
  }
  private val server = context.serverSocketFactory.createServerSocket(0, 16, InetAddress.getByName("127.0.0.1")) as SSLServerSocket
  val port get() = server.localPort
  val requests = CopyOnWriteArrayList<Message>()
  val snis = CopyOnWriteArrayList<String>()
  val connections = AtomicInteger()
  val applicationBytes = AtomicInteger()
  val requestSeen = CountDownLatch(1)
  private val completed = LinkedBlockingQueue<Unit>()
  val unexpected = CopyOnWriteArrayList<Throwable>()
  private val sockets = CopyOnWriteArrayList<Socket>()
  private val worker = startDaemon {
    while (!server.isClosed) {
      val socket = try { server.accept() as SSLSocket } catch (_: IOException) { break }
      sockets.add(socket); connections.incrementAndGet()
      startDaemon {
        try {
          socket.use { s ->
            s.soTimeout = 5000; s.startHandshake()
            val names = (s.session as ExtendedSSLSession).requestedServerNames
            snis.addAll(names.filterIsInstance<SNIHostName>().map { it.asciiName })
            val input = object : InputStream() {
              override fun read() = s.inputStream.read().also { if (it >= 0) applicationBytes.incrementAndGet() }
            }
            val request = readMessage(input); requests.add(request); requestSeen.countDown()
            handler(s, request)
          }
        } catch (_: IOException) {
          // Expected for negative TLS controls, cancellation and client retirement.
        } catch (error: Throwable) { unexpected.add(error) }
        finally { completed.offer(Unit) }
      }
    }
  }
  fun awaitCompleted(count: Int) {
    repeat(count) { check(completed.poll(5, TimeUnit.SECONDS) != null) { "fixture completion timeout" } }
    check(unexpected.isEmpty()) { "fixture error: $unexpected" }
  }
  override fun close() { server.close(); sockets.forEach { runCatching { it.close() } }; worker.join(1000) }
}

/** Memory fixture: authenticated SOCKS domain routing to an explicit loopback map only. */
private class SocksPeer(private val allowed: Map<Pair<String, Int>, Int>) : Closeable {
  private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
  val port get() = server.localPort
  val destinations = CopyOnWriteArrayList<Pair<String, Int>>()
  val connections = AtomicInteger()
  val authFailures = AtomicInteger()
  private val sockets = CopyOnWriteArrayList<Socket>()
  private val worker = startDaemon {
    while (!server.isClosed) {
      val client = try { server.accept() } catch (_: IOException) { break }
      sockets.add(client); connections.incrementAndGet()
      startDaemon {
        try { client.use { c ->
          c.soTimeout = 5000
          val input = DataInputStream(c.inputStream); val output = c.outputStream
          check(input.readUnsignedByte() == 5 && input.readUnsignedByte() == 1 && input.readUnsignedByte() == 2)
          output.write(byteArrayOf(5, 2)); output.flush(); check(input.readUnsignedByte() == 1)
          fun text() = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
          val user = text(); val pass = text()
          if (user != "lab-user" || pass != "lab-password") {
            authFailures.incrementAndGet(); output.write(byteArrayOf(1, 1)); output.flush(); return@use
          }
          output.write(byteArrayOf(1, 0)); output.flush()
          check(input.readUnsignedByte() == 5 && input.readUnsignedByte() == 1 && input.readUnsignedByte() == 0 && input.readUnsignedByte() == 3)
          val target = text() to input.readUnsignedShort()
          val localPort = allowed[target] ?: throw IOException("fixture destination forbidden")
          destinations.add(target)
          Socket("127.0.0.1", localPort).use { upstream ->
            sockets.add(upstream)
            output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 0)); output.flush()
            val outbound = startDaemon { runCatching { input.copyTo(upstream.outputStream); upstream.shutdownOutput() } }
            runCatching { upstream.inputStream.copyTo(output) }
            c.close(); upstream.close(); outbound.join(1000)
          }
        } } catch (_: IOException) { }
      }
    }
  }
  fun route(current: () -> Boolean = { true }, password: String = "lab-password", generation: Long = 42) = TailnetRoute(generation, port, "lab-user", password, current)
  override fun close() { server.close(); sockets.forEach { runCatching { it.close() } }; worker.join(1000) }
}

object PhaseAPlatformNativeTest {
  private var passed = 0
  private var failed = 0
  private fun test(name: String, work: () -> Unit) {
    try { work(); passed++; println("{\"schema\":1,\"scope\":\"offline-jvm\",\"case\":\"$name\",\"result\":\"pass\"}") }
    catch (error: Throwable) { failed++; System.err.println("FAIL $name: ${error.javaClass.simpleName}"); error.printStackTrace() }
  }
  private inline fun <reified T : Throwable> fails(work: () -> Any?): T {
    try { work() } catch (error: Throwable) { check(error is T) { "expected ${T::class.java.simpleName}, got ${error.javaClass.simpleName}" }; return error }
    error("expected failure")
  }
  private fun assertCredentials(message: Message) {
    check(message.headers["authorization"] == AUTH && message.headers["cookie"] == COOKIE && message.body == BODY)
    check(message.headers["proxy-authorization"] == null)
  }
  @JvmStatic fun main(args: Array<String>) {
    require(args.isEmpty()) // no real endpoint, files or credential input accepted
    val root = identity("phase-a-lab-root")
    val rogue = identity("phase-a-rogue-root")
    val good = identity(HOST, root)
    val wrongSan = identity(OTHER, root)
    val expired = identity(HOST, root, expired = true)
    val wrongCa = identity(HOST, rogue)
    test("default-jdk-ca-rejects-lab-root") { tlsCase(good, root, null, SSLHandshakeException::class.java) }
    test("memory-ca-positive-default-hostname-sni-socks") { tlsCase(good, root, root.cert, null) }
    test("untrusted-ca-no-http") { tlsCase(wrongCa, rogue, root.cert, SSLHandshakeException::class.java) }
    test("wrong-san-no-http") { tlsCase(wrongSan, root, root.cert, SSLPeerUnverifiedException::class.java) }
    test("expired-leaf-no-http") { tlsCase(expired, root, root.cert, SSLHandshakeException::class.java) }
    test("destination-guard-before-io") { guard(good, root) }
    test("socks-auth-rejected-no-tls") { socksRejected(good, root) }
    for (code in listOf(301, 302, 303, 307, 308)) for (target in listOf("same", "host", "port", "http")) {
      test("redirect-$code-$target") { redirect(good, root, code, target) }
    }
    test("all-other-3xx-rejected") {
      for (code in 300..399) if (code !in listOf(301, 302, 303, 307, 308)) redirect(good, root, code, "same")
    }
    test("cancel-inflight-no-replay") { cancellation(good, root, retire = false) }
    test("retire-inflight-no-late-success") { cancellation(good, root, retire = true) }
    test("retire-prepared-old-generation-no-dispatch") { retirePrepared(good, root) }
    println("{\"schema\":1,\"scope\":\"offline-jvm-not-android-or-serve\",\"passed\":$passed,\"failed\":$failed,\"androidSystemCa\":\"not-run\",\"realServe\":\"not-run\"}")
    check(failed == 0) { "$failed JVM prototype cases failed" }
  }
  private fun tlsCase(leaf: Identity, issuer: Identity, trusted: X509Certificate?, expected: Class<out Throwable>?) {
    TlsPeer(leaf, issuer).use { tls ->
      SocksPeer(mapOf((HOST to tls.port) to tls.port)).use { socks ->
        PlatformPrototype("https://$HOST:${tls.port}", socks.route(), trusted, true).use { platform ->
          if (expected == null) {
            check(platform.request("/api/v1/control") == 200)
            tls.awaitCompleted(1); assertCredentials(tls.requests.single())
            check(tls.requests.single().headers["host"] == "$HOST:${tls.port}")
            check(tls.snis.single() == HOST)
            println("{\"schema\":1,\"scope\":\"offline-jvm\",\"observation\":\"tls-positive\",\"trustMode\":\"memory-fixture\",\"tcp\":${tls.connections.get()},\"http\":${tls.requests.size},\"originalHostnameSni\":true}")
          } else {
            val error = fails<IOException> { platform.request("/api/v1/control") }
            check(expected.isInstance(error)) { "expected ${expected.simpleName}, got ${error.javaClass.simpleName}" }
            val causes = generateSequence(error as Throwable?) { it.cause }.toList()
            if (leaf.cert.notAfter.before(Date())) {
              check(causes.any { it is java.security.cert.CertificateExpiredException ||
                (it is java.security.cert.CertPathValidatorException && it.reason == java.security.cert.CertPathValidatorException.BasicReason.EXPIRED) })
            } else if (expected == SSLHandshakeException::class.java) {
              check(causes.any { it is java.security.cert.CertPathBuilderException })
            }
            tls.awaitCompleted(1); check(tls.requests.isEmpty() && tls.applicationBytes.get() == 0)
            println("{\"schema\":1,\"scope\":\"offline-jvm\",\"observation\":\"tls-negative\",\"failureType\":\"${error.javaClass.simpleName}\",\"tcp\":${tls.connections.get()},\"http\":${tls.requests.size},\"applicationBytes\":${tls.applicationBytes.get()}}")
          }
          check(tls.connections.get() == 1 && socks.destinations.single() == HOST to tls.port)
        }
      }
    }
  }
  private fun guard(good: Identity, root: Identity) {
    TlsPeer(good, root).use { tls -> SocksPeer(mapOf((HOST to tls.port) to tls.port)).use { socks ->
      val origin = "https://$HOST:${tls.port}"
      PlatformPrototype(origin, socks.route(), root.cert, true).use { p ->
        for (input in listOf("http://$HOST:${tls.port}/api/v1/x", "https://$OTHER:${tls.port}/api/v1/x", "https://$HOST:1/api/v1/x", "$origin/mobile/v2", "$origin/api/v1/../x", "$origin/api/v1/%2e%2e/x", "$origin/api/v1/%2fx", "$origin/api/v1/x#bad", "https://fake:fake@$HOST:${tls.port}/api/v1/x")) {
          fails<LabFailure> { p.prepare(input) }
        }
        check(socks.connections.get() == 0 && tls.connections.get() == 0)
        fails<IllegalArgumentException> { PlatformPrototype(origin, socks.route(), root.cert) }
      }
    } }
  }
  private fun socksRejected(good: Identity, root: Identity) {
    TlsPeer(good, root).use { tls -> SocksPeer(mapOf((HOST to tls.port) to tls.port)).use { socks ->
      PlatformPrototype("https://$HOST:${tls.port}", socks.route(password = "wrong"), root.cert, true).use { p ->
        fails<IOException> { p.request("/api/v1/control") }
        check(socks.authFailures.get() == 1 && socks.destinations.isEmpty() && tls.connections.get() == 0)
      }
    } }
  }
  private fun redirect(good: Identity, root: Identity, code: Int, target: String) {
    TlsPeer(good, root).use { sink ->
      lateinit var platform: TlsPeer
      platform = TlsPeer(good, root) { socket, _ ->
        val location = when (target) {
          "host" -> "https://$OTHER:${sink.port}/api/v1/capture"
          "port" -> "https://$HOST:${sink.port}/api/v1/capture"
          "http" -> "http://$HOST:${sink.port}/api/v1/capture"
          else -> "https://$HOST:${platform.port}/api/v1/capture"
        }
        reply(socket, code, location)
      }
      platform.use { source ->
        SocksPeer(mapOf((HOST to source.port) to source.port, (HOST to sink.port) to sink.port, (OTHER to sink.port) to sink.port)).use { socks ->
          PlatformPrototype("https://$HOST:${sink.port}", socks.route(), root.cert, true).use { control -> check(control.request("/api/v1/control", false) == 200) }
          sink.awaitCompleted(1)
          check(sink.requests.single().headers["authorization"] == null && sink.requests.single().headers["cookie"] == null && sink.requests.single().body.isEmpty())
          PlatformPrototype("https://$HOST:${source.port}", socks.route(), root.cert, true).use { p ->
            val error = fails<LabFailure> { p.request("/api/v1/redirect") }; check(error.code == "REDIRECT_REJECTED")
            source.awaitCompleted(1); assertCredentials(source.requests.single())
            check(source.requests.single().line == "POST /api/v1/redirect HTTP/1.1")
            check(sink.connections.get() == 1 && sink.requests.size == 1 && source.connections.get() == 1)
            check(socks.destinations.size == 2)
          }
        }
      }
    }
  }
  private fun cancellation(good: Identity, root: Identity, retire: Boolean) {
    val release = CountDownLatch(1)
    TlsPeer(good, root, { socket, _ -> release.bounded(); runCatching { reply(socket) }; Unit }).use { tls ->
      SocksPeer(mapOf((HOST to tls.port) to tls.port)).use { socks ->
        val current = AtomicBoolean(true)
        PlatformPrototype("https://$HOST:${tls.port}", socks.route({ current.get() }), root.cert, true).use { p ->
          val call = p.prepare("https://$HOST:${tls.port}/api/v1/hold")
          val result = CompletableFuture<Throwable>()
          startDaemon { try { p.execute(call); result.complete(AssertionError("late success")) } catch (error: Throwable) { result.complete(error) } }
          try {
            tls.requestSeen.bounded()
            if (retire) { current.set(false); p.retire() } else call.cancel()
            check(result.bounded() is IOException) // resolves while server withholds response
            check(call.isCanceled()); check(p.client.connectionPool.connectionCount() == 0)
            check(tls.requests.size == 1 && socks.destinations.size == 1); assertCredentials(tls.requests.single())
            if (retire) check(fails<LabFailure> { p.request("/api/v1/control") }.code == "GENERATION_RETIRED")
          } finally { release.countDown() }
        }
      }
    }
  }
  private fun retirePrepared(good: Identity, root: Identity) {
    TlsPeer(good, root).use { tls -> SocksPeer(mapOf((HOST to tls.port) to tls.port)).use { socks ->
      val origin = "https://$HOST:${tls.port}"
      PlatformPrototype(origin, socks.route(generation = 42), root.cert, true).use { old ->
        val call = old.prepare("$origin/api/v1/control"); old.retire()
        check(fails<LabFailure> { old.execute(call) }.code == "GENERATION_RETIRED")
        check(call.isCanceled() && socks.connections.get() == 0)
        PlatformPrototype(origin, socks.route(generation = 43), root.cert, true).use { fresh ->
          check(old.client.connectionPool !== fresh.client.connectionPool && old.generation != fresh.generation)
          check(fresh.request("/api/v1/control") == 200); tls.awaitCompleted(1)
          check(socks.connections.get() == 1 && tls.requests.size == 1)
          check(fails<LabFailure> { old.request("/api/v1/control") }.code == "GENERATION_RETIRED")
        }
      }
    } }
  }
}
