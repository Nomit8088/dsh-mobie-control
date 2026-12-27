package dev.dshmobile.nativemod

import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Offline integration of the actual TLS, SOCKS, cache and transport production sources. */
class TailnetPinnedTlsTest private constructor(private val certificates: Path) {
  companion object {
    @JvmStatic fun main(args: Array<String>) = TailnetPinnedTlsTest(Path.of(args.single())).run()
  }

  private fun run() {
    val names = listOf("https-valid", "https-wrong-pin", "socks-rejected", "cancel-before-dispatch", "cancel-after-dispatch", "retire-after-dispatch", "wss-valid", "wss-wrong-pin", "wss-http-404", "wss-http-503", "wss-close-before-open", "wss-close-during-upgrade", "wss-retire-during-upgrade", "queued-work-retired", "route-wait-work-retired", "bot-wss")
    for (name in names) generateLocalTlsCertificate(certificates.resolve("$name.p12"))
    val tests: List<() -> Unit> = listOf(::httpsValid, ::httpsWrongPin, ::socksRejected, ::cancelBeforeDispatch, { cancelledAfterDispatch(false) }, { cancelledAfterDispatch(true) }, ::wssValid, ::wssWrongPin, { wssHttpRejected(404, "ERR_BRIDGE_ENDPOINT_NOT_FOUND") }, { wssHttpRejected(503, "ERR_BRIDGE_UNAVAILABLE") }, ::wssCloseBeforeOpen, { wssCloseDuringUpgrade(false) }, { wssCloseDuringUpgrade(true) }, { queuedWorkRetired(false) }, { queuedWorkRetired(true) }, ::botSocket)
    val failures = ArrayList<Throwable>()
    tests.forEachIndexed { index, test ->
      try { test(); println("PASS ${names[index]}") }
      catch (error: Throwable) { failures.add(error); System.err.println("FAIL ${names[index]}: $error"); error.printStackTrace() }
    }
    check(failures.isEmpty()) { "Tailnet pinned TLS JVM integration: ${tests.size - failures.size} passed, ${failures.size} failed" }
    println("Tailnet pinned TLS JVM integration: ${tests.size} passed (offline localhost only)")
  }

  private inner class Harness(val name: String, beforeRoute: () -> Unit = {}, handler: (javax.net.ssl.SSLSocket, HttpMessage) -> Unit) : AutoCloseable {
    val host = "unresolvable-${UUID.randomUUID()}.test-only.ts.net"
    val current = AtomicBoolean(true)
    val tls = LocalTlsPeer(certificates.resolve("$name.p12"), handler)
    val proxy = AuthenticatedSocksPeer(tls.port, host)
    val cache = PinnedClientCache { hostname -> check(hostname == host); beforeRoute(); proxy.route { current.get() } }
    val events = LinkedBlockingQueue<Map<String, Any?>>()
    val history = CopyOnWriteArrayList<Map<String, Any?>>()
    val transport = PinnedTransport(cache, {}, { history.add(it); events.add(it) })
    val url get() = "https://$host:${tls.port}/pair/claim"
    val wss get() = "wss://$host:${tls.port}/mobile/v3"
    fun request(id: Int = 1, pin: String = tls.pin): Map<String, Any?> = transport.request(url, pin, "POST", mapOf("Content-Type" to "application/json"), "{\"proof\":\"must-stay-pinned\"}", id)
    fun event(expected: String): Map<String, Any?> {
      val event = events.poll(WAIT_SECONDS, TimeUnit.SECONDS) ?: error("Missing $expected event")
      check(event["event"] == expected) { "Expected $expected, got $event" }; return event
    }
    override fun close() { transport.dispose(); proxy.close(); tls.close() }
  }
  private fun failure(code: String, work: () -> Any?): PinnedTransportException {
    val error = try { work(); error("Expected $code") } catch (error: PinnedTransportException) { error }
    check(error.code == code) { "Expected $code, got ${error.code}: ${error.message}" }; return error
  }
  private fun async(work: () -> Any?): CompletableFuture<Any?> = CompletableFuture<Any?>().also { result ->
    daemon("tailnet-test-request") { try { result.complete(work()) } catch (error: Throwable) { result.complete(error) } }
  }
  private fun assertCancelled(result: CompletableFuture<Any?>) {
    val error = result.bounded(); check(error is PinnedTransportException && error.code == "ERR_REQUEST_CANCELLED") { "Late result escaped cancellation: $error" }
  }
  private fun assertNoApplicationRequest(h: Harness) {
    // TLS 1.3 may report the client's fatal alert on startHandshake or on first read.
    runCatching { h.tls.done.bounded() }.onFailure { error ->
      var cause: Throwable? = error
      while (cause?.cause != null) cause = cause.cause
      check(cause is javax.net.ssl.SSLException) { "Unexpected TLS server failure: $error" }
    }
    check(h.tls.requests.get() == 0 && h.tls.applicationBytes.get() == 0) { "Application bytes reached the peer before pin acceptance" }
    h.proxy.done.bounded()
    check(h.proxy.destination.bounded() == (h.host to h.tls.port))
  }

  private fun httpsValid() {
    Harness("https-valid") { socket, request ->
      check(request.firstLine == "POST /pair/claim HTTP/1.1")
      check(request.body == "{\"proof\":\"must-stay-pinned\"}")
      respond(socket.outputStream, "authenticated-through-socks")
    }.use { h ->
      val response = h.request()
      check(response["status"] == 200 && response["text"] == "authenticated-through-socks")
      check((response["tls"] as Map<*, *>)["peerSpkiB64"] == h.tls.pin) { "Expected peer SPKI ${h.tls.pin}, got TLS metadata ${response["tls"]}" }
      check(h.proxy.destination.bounded() == (h.host to h.tls.port))
      h.tls.done.bounded(); check(h.tls.requests.get() == 1); h.proxy.done.bounded()
    }
  }
  private fun httpsWrongPin() {
    Harness("https-wrong-pin") { _, _ -> error("Wrong pin leaked HTTPS request/body") }.use { h ->
      val error = failure("ERR_TLS_PIN_MISMATCH") { h.request(pin = "A".repeat(43)) }
      check(error.actualSpkiB64 == h.tls.pin); assertNoApplicationRequest(h)
    }
  }
  private fun socksRejected() {
    // The TLS endpoint is not started: rejected local credentials must never reach it.
    val host = "unresolvable-${UUID.randomUUID()}.test-only.ts.net"
    AuthenticatedSocksPeer(9, host, "different-password").use { proxy ->
      val cache = PinnedClientCache { proxy.route() }
      val transport = PinnedTransport(cache, {}, {})
      try {
        failure("ERR_TRANSPORT") { transport.request("https://$host:9/", "A".repeat(43), "POST", emptyMap(), "private-body", 1) }
        proxy.done.bounded(); check(!proxy.destination.isDone)
      } finally { transport.dispose() }
    }
  }
  private fun cancelBeforeDispatch() {
    Harness("cancel-before-dispatch") { _, _ -> error("Cancelled request reached TLS endpoint") }.use { h ->
      h.transport.cancelRequest(1)
      failure("ERR_REQUEST_CANCELLED") { h.request() }
      check(h.proxy.connections.get() == 0 && h.tls.requests.get() == 0)
    }
  }
  private fun queuedWorkRetired(waitForRoute: Boolean) {
    val name = if (waitForRoute) "route-wait-work-retired" else "queued-work-retired"
    for (websocket in listOf(false, true)) {
      val held = CountDownLatch(1)
      val release = CountDownLatch(1)
      val gate = TailnetIntentGate()
      // This is captured at native bridge receipt, before work waits for an executor/node lock.
      val operationIsCurrent = gate.captureOperation()
      val beforeRoute = { if (waitForRoute) { held.countDown(); release.awaitChecked() }; Unit }
      Harness(name, beforeRoute) { _, _ -> error("Old queued work reached the new network") }.use { h ->
        val result = async {
          if (!waitForRoute) { held.countDown(); release.awaitChecked() }
          if (websocket) h.transport.openSocket(h.wss, h.tls.pin, 1, operationIsCurrent)
          else h.transport.request(h.url, h.tls.pin, "POST", emptyMap(), "never-dispatch", 1, operationIsCurrent)
        }
        try {
          held.awaitChecked()
          gate.issue(true) // Pause/logout retires the queued work.
          check(gate.resume(gate.issue(false))) // A later explicit start/login enables a NEW node.
        } finally { release.countDown() }
        val error = result.bounded()
        val expected = if (websocket) "ERR_SOCKET_CLOSED" else "ERR_REQUEST_CANCELLED"
        check(error is PinnedTransportException && error.code == expected) { "Queued work escaped retirement: $error" }
        check(h.proxy.connections.get() == 0 && h.tls.requests.get() == 0)
        check(h.history.none { it["event"] == "open" })
      }
    }
  }

  private fun cancelledAfterDispatch(retire: Boolean) {
    val release = CountDownLatch(1)
    val name = if (retire) "retire-after-dispatch" else "cancel-after-dispatch"
    Harness(name) { socket, request ->
      check(request.body.contains("must-stay-pinned")); release.awaitChecked()
      // The server already saw a side-effecting POST. It may finish late; the caller must not
      // accept a success or automatically replay it after cancellation/route retirement.
      runCatching { respond(socket.outputStream, "late-server-success") }
    }.use { h ->
      val result = async { h.request() }
      try {
        h.tls.requestSeen.awaitChecked()
        if (retire) { h.current.set(false); h.transport.retireTailnet() } else h.transport.cancelRequest(1)
        // This must finish while the peer still withholds its response, proving native abort.
        assertCancelled(result)
      } finally { release.countDown() }
      h.tls.done.bounded(); h.proxy.done.bounded()
      check(h.tls.requests.get() == 1 && h.proxy.connections.get() == 1) { "A cancelled side effect was replayed" }
      if (retire) failure("ERR_REQUEST_CANCELLED") { h.request(2) }
    }
  }
  private fun wssValid() {
    val fromClient = CompletableFuture<String>()
    val finish = CountDownLatch(1)
    Harness("wss-valid") { socket, request ->
      check(request.firstLine == "GET /mobile/v3 HTTP/1.1")
      upgrade(socket.outputStream, request); sendText(socket.outputStream, "signed-challenge-placeholder")
      fromClient.complete(readClientText(socket.inputStream)); finish.awaitChecked()
    }.use { h ->
      try {
        failure("ERR_INVALID_ARGUMENT") { h.transport.openSocket(h.wss.replace("/mobile/v3", "/mobile/v2"), h.tls.pin, 1) }
        check(h.proxy.connections.get() == 0)
        h.transport.openSocket(h.wss, h.tls.pin, 1)
        h.event("open"); check(h.event("text")["text"] == "signed-challenge-placeholder")
        h.transport.sendSocket(1, "client-proof-placeholder")
        check(fromClient.bounded() == "client-proof-placeholder")
        check(h.proxy.destination.bounded() == (h.host to h.tls.port))
        check(h.transport.probeTailnetPath(2) { _, _, _ -> error("unrelated socket") } == null)
        val sample = mapOf("path" to "direct", "latencyMs" to 42)
        check(h.transport.probeTailnetPath(1) { host, port, current ->
          check(host == h.host && port == h.tls.port && current())
          sample
        } == sample)
        check(h.transport.probeTailnetPath(1) { _, _, current ->
          h.transport.closeSocket(1, 1006, "test-complete")
          check(!current())
          sample
        } == null)
        h.event("close")
        check(h.transport.probeTailnetPath(1) { _, _, _ -> error("closed socket") } == null)
      } finally { finish.countDown() }
      h.tls.done.bounded(); h.proxy.done.bounded(); check(h.tls.requests.get() == 1)
    }
  }
  private fun botSocket() {
    val host = "bot.example.ts.net"
    for (reply in listOf<Byte>(2, 4, 7)) {
      AuthenticatedSocksPeer(443, host, failureReply = reply).use { proxy ->
        val errors = LinkedBlockingQueue<String>()
        val transport = PinnedTransport(PinnedClientCache { proxy.route() }, {}, { event ->
          if (event["event"] == "error") errors.add(event["errorCode"] as String)
        })
        try {
          transport.openSocket("wss://$host/bot/v1", "A".repeat(43), 1)
          val expected = if (reply.toInt() == 4) "ERR_BOT_NETWORK" else "ERR_TRANSPORT"
          check(errors.poll(WAIT_SECONDS, TimeUnit.SECONDS) == expected) { "Unexpected classification for SOCKS reply $reply" }
          proxy.done.bounded()
        } finally { transport.dispose() }
      }
    }
    Harness("bot-wss") { _, _ -> error("Wrong Bot pin leaked upgrade") }.use { h ->
      h.transport.openSocket("wss://${h.host}:${h.tls.port}/bot/v1", "A".repeat(43), 1)
      check(h.event("error")["errorCode"] == "ERR_TLS_PIN_MISMATCH")
      h.event("close"); assertNoApplicationRequest(h)
    }
    for (rejected in listOf(true, false)) {
      val finish = CountDownLatch(1)
      Harness("bot-wss") { socket, request ->
        check(request.firstLine == "GET /bot/v1 HTTP/1.1")
        if (rejected) {
          socket.outputStream.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".toByteArray())
          socket.outputStream.flush()
        } else {
          upgrade(socket.outputStream, request); finish.awaitChecked()
        }
      }.use { h ->
        try {
          h.transport.openSocket("wss://${h.host}:${h.tls.port}/bot/v1", h.tls.pin, 1)
          if (rejected) {
            val error = h.event("error")
            check(error["httpStatus"] == 403 && error["errorCode"] != "ERR_BOT_NETWORK")
          } else {
            h.event("open")
            check(h.transport.probeTailnetPath(1) { target, port, current ->
              check(target == h.host && port == h.tls.port && current())
              mapOf("path" to "direct")
            } != null)
            h.transport.closeSocket(1, 1006, "test-complete")
          }
          h.event("close")
        } finally { finish.countDown() }
        h.tls.done.bounded(); h.proxy.done.bounded()
      }
    }
  }
  private fun wssWrongPin() {
    Harness("wss-wrong-pin") { _, _ -> error("Wrong pin leaked WSS upgrade") }.use { h ->
      h.transport.openSocket(h.wss, "A".repeat(43), 1)
      val error = h.event("error")
      check(error["errorCode"] == "ERR_TLS_PIN_MISMATCH" && error["actualSpkiB64"] == h.tls.pin)
      h.event("close"); assertNoApplicationRequest(h)
      check(h.history.none { it["event"] == "open" || it["event"] == "text" })
    }
  }
  private fun wssHttpRejected(status: Int, expectedCode: String) {
    Harness("wss-http-$status") { socket, _ ->
      val reason = if (status == 503) "Service Unavailable" else "Not Found"
      val hints = "Retry-After: 7\r\nX-Cetus-Error: authority/refreshing\r\n"
      socket.outputStream.write("HTTP/1.1 $status $reason\r\n${hints}Connection: close\r\nContent-Length: 0\r\n\r\n".toByteArray(Charsets.US_ASCII))
      socket.outputStream.flush()
    }.use { h ->
      h.transport.openSocket(h.wss, h.tls.pin, 1)
      val error = h.event("error")
      check(error["errorCode"] == expectedCode && error["httpStatus"] == status) { "Expected $expectedCode/$status, got $error" }
      check(error["retryAfterMs"] == if (status == 503) 7000 else null)
      check(error["authorityRefreshing"] == (status == 503))
      h.event("close")
      h.tls.done.bounded(); h.proxy.done.bounded()
    }
  }
  private fun wssCloseBeforeOpen() {
    Harness("wss-close-before-open") { _, _ -> error("Closed WSS reached peer") }.use { h ->
      h.transport.closeSocket(1, 1006, "cancel-before-open"); h.event("close")
      failure("ERR_INVALID_ARGUMENT") { h.transport.openSocket(h.wss, h.tls.pin, 1) }
      check(h.proxy.connections.get() == 0 && h.history.size == 1)
    }
  }
  private fun wssCloseDuringUpgrade(retire: Boolean) {
    val release = CountDownLatch(1)
    val name = if (retire) "wss-retire-during-upgrade" else "wss-close-during-upgrade"
    Harness(name) { socket, request ->
      release.awaitChecked()
      runCatching { upgrade(socket.outputStream, request); sendText(socket.outputStream, "late-challenge") }
    }.use { h ->
      try {
        h.transport.openSocket(h.wss, h.tls.pin, 1); h.tls.requestSeen.awaitChecked()
        check(h.transport.probeTailnetPath(1) { _, _, _ -> error("upgrade pending") } == null)
        if (retire) { h.current.set(false); h.transport.retireTailnet() }
        else h.transport.closeSocket(1, 1006, "cancel-during-upgrade")
        h.event("close")
      } finally { release.countDown() }
      h.tls.done.bounded(); h.proxy.done.bounded()
      check(h.events.poll(200, TimeUnit.MILLISECONDS) == null) { "Late WSS event escaped close fence" }
      check(h.history.size == 1 && h.history.single()["event"] == "close")
    }
  }
}
