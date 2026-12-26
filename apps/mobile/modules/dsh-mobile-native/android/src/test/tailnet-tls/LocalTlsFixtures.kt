package dev.dshmobile.nativemod

import java.io.Closeable
import java.io.DataInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.nio.file.Path
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

internal const val WAIT_SECONDS = 5L
internal fun CountDownLatch.awaitChecked() { check(await(WAIT_SECONDS, TimeUnit.SECONDS)) { "Timed out waiting for test peer" } }
internal fun <T> CompletableFuture<T>.bounded(): T = get(WAIT_SECONDS, TimeUnit.SECONDS)
internal fun daemon(name: String, work: () -> Unit): Thread = Thread(work, name).apply { isDaemon = true; start() }

internal fun generateLocalTlsCertificate(p12: Path) {
  val bin = Path.of(System.getProperty("java.home"), "bin")
  val keytool = bin.resolve("keytool").takeIf(Files::isExecutable) ?: bin.resolve("keytool.exe")
  val log = Files.createTempFile(p12.parent, "keytool-", ".log")
  try {
    val process = ProcessBuilder(
      keytool.toString(), "-genkeypair", "-alias", "peer", "-keyalg", "EC", "-groupname", "secp256r1",
      "-validity", "2", "-dname", "CN=localhost-test-only", "-storetype", "PKCS12", "-keystore", p12.toString(),
      "-storepass", "test-only-password", "-keypass", "test-only-password", "-noprompt",
    ).redirectErrorStream(true).redirectOutput(log.toFile()).start()
    try {
      check(process.waitFor(30, TimeUnit.SECONDS)) { "Timed out generating test certificate ${p12.fileName}" }
      check(process.exitValue() == 0) { "Could not generate test certificate ${p12.fileName}: ${Files.readString(log)}" }
    } finally {
      if (process.isAlive) process.destroyForcibly().waitFor(5, TimeUnit.SECONDS)
    }
  } finally { Files.deleteIfExists(log) }
}

internal data class HttpMessage(val firstLine: String, val headers: Map<String, String>, val body: String)
internal fun readHttp(input: InputStream): HttpMessage {
  val bytes = ArrayList<Byte>()
  while (true) {
    val next = input.read()
    check(next >= 0) { "Peer closed before HTTP headers" }
    bytes.add(next.toByte())
    check(bytes.size <= 32768) { "HTTP header bound exceeded" }
    if (bytes.size >= 4 && bytes.takeLast(4) == listOf<Byte>(13, 10, 13, 10)) break
  }
  val lines = bytes.toByteArray().toString(Charsets.US_ASCII).split("\r\n")
  val headers = lines.drop(1).filter { it.contains(':') }.associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
  val length = headers["content-length"]?.toInt() ?: 0
  check(length in 0..32768)
  val body = input.readNBytes(length)
  check(body.size == length)
  return HttpMessage(lines.first(), headers, body.toString(Charsets.UTF_8))
}
internal fun respond(output: OutputStream, text: String) {
  val body = text.toByteArray(Charsets.UTF_8)
  output.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
  output.write(body); output.flush()
}
internal fun upgrade(output: OutputStream, request: HttpMessage) {
  check(request.headers["upgrade"]?.lowercase() == "websocket")
  val digest = MessageDigest.getInstance("SHA-1").digest((request.headers.getValue("sec-websocket-key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII))
  val accept = java.util.Base64.getEncoder().encodeToString(digest)
  output.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray(Charsets.US_ASCII)); output.flush()
}
internal fun sendText(output: OutputStream, text: String) {
  val bytes = text.toByteArray(Charsets.UTF_8); check(bytes.size < 126)
  output.write(byteArrayOf(0x81.toByte(), bytes.size.toByte())); output.write(bytes); output.flush()
}
internal fun readClientText(input: InputStream): String {
  val data = DataInputStream(input)
  check(data.readUnsignedByte() == 0x81)
  val maskLength = data.readUnsignedByte(); check(maskLength and 0x80 != 0)
  val length = maskLength and 0x7f; check(length < 126)
  val mask = ByteArray(4).also(data::readFully)
  val payload = ByteArray(length).also(data::readFully)
  return ByteArray(length) { (payload[it].toInt() xor mask[it % 4].toInt()).toByte() }.toString(Charsets.UTF_8)
}

/** One real JDK TLS endpoint per test; the self-signed certificate has no MagicDNS SAN. */
internal class LocalTlsPeer(p12: Path, private val handle: (SSLSocket, HttpMessage) -> Unit) : Closeable {
  private val store = KeyStore.getInstance("PKCS12").apply { Files.newInputStream(p12).use { load(it, "test-only-password".toCharArray()) } }
  val pin = Base64Url.sha256Base64Url(store.getCertificate("peer").publicKey.encoded)
  private val context = SSLContext.getInstance("TLS").apply {
    val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, "test-only-password".toCharArray()) }
    init(keys.keyManagers, null, null)
  }
  private val listener = (context.serverSocketFactory.createServerSocket(0, 4, InetAddress.getLoopbackAddress()) as SSLServerSocket).apply { soTimeout = 5000 }
  val port: Int get() = listener.localPort
  val requests = AtomicInteger()
  val applicationBytes = AtomicInteger()
  val handshakes = AtomicInteger()
  val requestSeen = CountDownLatch(1)
  val done = CompletableFuture<Unit>()
  @Volatile var handshakeFailure: Throwable? = null
  @Volatile private var accepted: Socket? = null
  private val worker = daemon("tailnet-test-tls") {
    try {
      (listener.accept() as SSLSocket).use { socket ->
        accepted = socket; socket.soTimeout = 5000
        try { socket.startHandshake(); handshakes.incrementAndGet() }
        catch (error: javax.net.ssl.SSLException) { handshakeFailure = error; return@use }
        val decrypted = socket.inputStream
        val observed = object : InputStream() {
          override fun read(): Int = decrypted.read().also { if (it >= 0) applicationBytes.incrementAndGet() }
          override fun read(buffer: ByteArray, offset: Int, length: Int): Int = decrypted.read(buffer, offset, length).also { if (it > 0) applicationBytes.addAndGet(it) }
        }
        val request = readHttp(observed)
        requests.incrementAndGet(); requestSeen.countDown()
        handle(socket, request)
      }
      done.complete(Unit)
    } catch (error: Throwable) { done.completeExceptionally(error) }
  }
  override fun close() { listener.close(); accepted?.close(); worker.join(1000) }
}

/** Test-only authenticated SOCKS5 relay. Only the asserted name/port may reach loopback TLS. */
internal class AuthenticatedSocksPeer(private val targetPort: Int, val hostname: String, private val acceptedPassword: String = "native-only-password",
  private val failureReply: Byte? = null) : Closeable {
  private val listener = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 5000 }
  val port: Int get() = listener.localPort
  val connections = AtomicInteger()
  val destination = CompletableFuture<Pair<String, Int>>()
  val done = CompletableFuture<Unit>()
  private val sockets = Collections.synchronizedList(ArrayList<Socket>())
  private val worker = daemon("tailnet-test-socks") {
    try {
      listener.accept().use { client ->
        sockets.add(client); connections.incrementAndGet(); client.soTimeout = 5000
        val input = DataInputStream(client.inputStream); val output = client.outputStream
        check(input.readUnsignedByte() == 5 && input.readUnsignedByte() == 1 && input.readUnsignedByte() == 2)
        output.write(byteArrayOf(5, 2)); output.flush()
        check(input.readUnsignedByte() == 1)
        val user = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
        val password = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
        check(user == "native-only-user")
        if (password != acceptedPassword) {
          output.write(byteArrayOf(1, 1)); output.flush()
          check(input.read() == -1) { "Rejected authentication did not close socket" }
        } else {
          output.write(byteArrayOf(1, 0)); output.flush()
          check(input.readUnsignedByte() == 5 && input.readUnsignedByte() == 1 && input.readUnsignedByte() == 0 && input.readUnsignedByte() == 3)
          val host = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.US_ASCII)
          val requestedPort = input.readUnsignedShort()
          check(host == hostname && requestedPort == targetPort) { "Unexpected SOCKS destination: $host:$requestedPort" }
          destination.complete(host to requestedPort)
          if (failureReply != null) {
            output.write(byteArrayOf(5, failureReply, 0, 1, 0, 0, 0, 0, 0, 0)); output.flush()
            return@use
          }
          Socket("127.0.0.1", targetPort).use { upstream ->
            sockets.add(upstream); upstream.soTimeout = 5000
            output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 1)); output.flush()
            val outbound = daemon("tailnet-test-socks-out") {
              try { input.copyTo(upstream.outputStream); upstream.shutdownOutput() } catch (_: java.io.IOException) { }
            }
            try { upstream.inputStream.copyTo(output) } catch (_: java.io.IOException) { }
            client.close(); upstream.close(); outbound.join(1000)
          }
        }
      }
      done.complete(Unit)
    } catch (error: Throwable) { done.completeExceptionally(error) }
  }
  fun route(current: () -> Boolean = { true }) = TailnetRoute(42, port, "native-only-user", "native-only-password", current)
  override fun close() {
    listener.close(); synchronized(sockets) { sockets.forEach { runCatching { it.close() } } }; worker.join(1000)
  }
}
