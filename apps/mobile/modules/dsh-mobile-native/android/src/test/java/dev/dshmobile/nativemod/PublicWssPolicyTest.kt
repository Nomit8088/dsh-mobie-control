package dev.dshmobile.nativemod

/**
 * Plain-JVM regression for [PublicWssPolicy] and [PlatformGenerationGate] integration.
 */
internal object PublicWssPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, body: () -> Unit) {
      body()
      passed++
      println("PASS $name")
    }
    fun expectCode(code: String, body: () -> Unit) {
      try {
        body()
      } catch (error: PublicWssException) {
        check(error.code == code) { "expected $code but got ${error.code}: ${error.message}" }
        return
      }
      throw AssertionError("expected PublicWssException($code)")
    }

    test("accepts canonical public DNS wss://.../bot/v1 with optional non-443 port") {
      val standard = PublicWssPolicy.parseUrl("wss://bots.example.com/bot/v1")
      check(standard.url == "wss://bots.example.com/bot/v1")
      check(standard.host == "bots.example.com")
      check(standard.port == 443)
      check(standard.path == "/bot/v1")

      val customPort = PublicWssPolicy.parseUrl("wss://node-1.bots.example.org:8443/bot/v1")
      check(customPort.host == "node-1.bots.example.org")
      check(customPort.port == 8443)

      val punycode = PublicWssPolicy.parseUrl("wss://bot.xn--p1ai/bot/v1")
      check(punycode.host == "bot.xn--p1ai")
    }

    test("rejects plaintext ws://, https://, uppercase, IP literals, .ts.net and local suffixes") {
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("ws://bots.example.com/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("https://bots.example.com/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://1.2.3.4/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://100.64.0.10/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://127.0.0.1:8443/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://node.tailnet.ts.net/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://bot.localhost/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://bot.local/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://bot.internal/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("wss://singlelabel/bot/v1") }
      expectCode(PublicWssException.INVALID_URL) { PublicWssPolicy.parseUrl("wss://[::1]/bot/v1") }
      expectCode(PublicWssException.INVALID_URL) { PublicWssPolicy.parseUrl("wss://BOTS.example.com/bot/v1") }
      expectCode(PublicWssException.INSECURE_TRANSPORT) { PublicWssPolicy.parseUrl("ws://127.0.0.1:9000/bot/v1") }
      val loop = PublicWssPolicy.parseUrl("ws://127.0.0.1:9000/bot/v1", allowLoopback = true)
      check(loop.host == "127.0.0.1" && loop.port == 9000)
    }

    test("rejects non-canonical :443, userinfo, query, fragment, wrong path and whitespace") {
      for (raw in listOf(
        "wss://bots.example.com:443/bot/v1",
        "wss://user:pass@bots.example.com/bot/v1",
        "wss://bots.example.com/bot/v1?token=1",
        "wss://bots.example.com/bot/v1#frag",
        "wss://bots.example.com/mobile/v3",
        "wss://bots.example.com/bot/v1/",
        "wss://bots.example.com:0/bot/v1",
        "wss://bots.example.com:70000/bot/v1",
        " wss://bots.example.com/bot/v1",
        "wss://bots.example.com/bot/v1 ",
        "wss://bots.example.com/bot/v1\\evil",
      )) {
        expectCode(PublicWssException.INVALID_URL) { PublicWssPolicy.parseUrl(raw) }
      }
    }

    test("accepts /api/v1/app/events allow-listed path and rejects query or unknown paths") {
      val events = PublicWssPolicy.parseUrl("wss://platform.example.com/api/v1/app/events")
      check(events.host == "platform.example.com" && events.port == 443 && events.path == "/api/v1/app/events")
      val eventsPort = PublicWssPolicy.parseUrl("wss://platform.example.com:8443/api/v1/app/events")
      check(eventsPort.port == 8443 && eventsPort.path == "/api/v1/app/events")
      val eventsLoop = PublicWssPolicy.parseUrl("ws://127.0.0.1:9100/api/v1/app/events", allowLoopback = true)
      check(eventsLoop.host == "127.0.0.1" && eventsLoop.port == 9100 && eventsLoop.path == "/api/v1/app/events")
      expectCode(PublicWssException.INSECURE_TRANSPORT) {
        PublicWssPolicy.parseUrl("ws://127.0.0.1:9100/api/v1/app/events", allowLoopback = false)
      }
      expectCode(PublicWssException.INSECURE_TRANSPORT) {
        PublicWssPolicy.parseUrl("ws://platform.example.com/api/v1/app/events")
      }
      for (bad in listOf(
        "wss://platform.example.com/api/v1/app/events?token=1",
        "wss://platform.example.com/api/v1/app/events/",
        "wss://platform.example.com/api/v1/app/events#frag",
        "wss://platform.example.com/api/v1/other",
        "wss://platform.example.com:443/api/v1/app/events",
        "wss://user@platform.example.com/api/v1/app/events",
      )) {
        expectCode(PublicWssException.INVALID_URL) { PublicWssPolicy.parseUrl(bad) }
      }
      expectCode(PublicWssException.INSECURE_TRANSPORT) {
        PublicWssPolicy.parseUrl("ws://127.0.0.1:9100/api/v1/other", allowLoopback = true)
      }
    }

    test("rejects restricted headers and control characters") {
      for (name in listOf(
        "Authorization",
        "cookie",
        "Set-Cookie",
        "Host",
        "Origin",
        "Connection",
        "Upgrade",
        "Sec-WebSocket-Key",
      )) {
        expectCode(PublicWssException.CREDENTIAL_LEAK) {
          PublicWssPolicy.validateHeaders(mapOf(name to "value"))
        }
      }
      expectCode(PublicWssException.INVALID_REQUEST) {
        PublicWssPolicy.validateHeaders(mapOf("x-custom" to "bad\r\nvalue"))
      }
      PublicWssPolicy.validateHeaders(mapOf("x-client-trace" to "trace-1"))
    }

    test("enforces 256 KiB UTF-8 frame limit and 3xx redirect rejection") {
      PublicWssPolicy.validateFrame("a".repeat(PublicWssPolicy.MAX_FRAME_BYTES))
      expectCode(PublicWssException.FRAME_TOO_LARGE) {
        PublicWssPolicy.validateFrame("a".repeat(PublicWssPolicy.MAX_FRAME_BYTES + 1))
      }
      // Multi-byte UTF-8 check: 87382 Chinese chars * 3 bytes = 262146 > 262144
      expectCode(PublicWssException.FRAME_TOO_LARGE) {
        PublicWssPolicy.validateFrame("中".repeat(87_382))
      }
      check(PublicWssPolicy.isRedirect(301))
      check(PublicWssPolicy.isRedirect(302))
      check(PublicWssPolicy.isRedirect(307))
      check(PublicWssPolicy.isRedirect(308))
      check(!PublicWssPolicy.isRedirect(101))
      check(!PublicWssPolicy.isRedirect(200))
      check(!PublicWssPolicy.isRedirect(404))
    }

    test("TLS failures, rejected upgrades and socket loss remain distinguishable") {
      val lost = java.net.SocketException("connection reset")
      check(PublicWssPolicy.failureCode(lost, null) == "ERR_BOT_NETWORK")
      check(PublicWssPolicy.failureCode(java.io.EOFException(), null) == "ERR_BOT_NETWORK")
      check(PublicWssPolicy.failureCode(javax.net.ssl.SSLHandshakeException("certificate"), null) == "ERR_BOT_TLS")
      check(PublicWssPolicy.failureCode(javax.net.ssl.SSLPeerUnverifiedException("host"), null) == "ERR_BOT_TLS")
      check(PublicWssPolicy.failureCode(lost, 403) == "ERR_BOT_UPGRADE_REJECTED")
      check(PublicWssPolicy.failureCode(lost, 302) == PublicWssException.REDIRECT)
      check(PublicWssPolicy.failureCode(lost, 404) == "ERR_BOT_ENDPOINT_NOT_FOUND")
      check(PublicWssPolicy.failureCode(lost, 503) == "ERR_BOT_UNAVAILABLE")
    }

    test("generation gate invalidates captured public wss generations on bump") {
      val gate = PlatformGenerationGate("boot-bot-1")
      val captured = gate.current()
      check(gate.accepts(captured))
      gate.bumpConnection()
      check(!gate.accepts(captured))
      val next = gate.current()
      check(gate.accepts(next))
      gate.adopt(next.connectionGeneration + 1, next.taskGeneration)
      check(!gate.accepts(next))
      check(PublicWssPolicy.safeCloseReason("中".repeat(60)).toByteArray(Charsets.UTF_8).size <= PublicWssPolicy.MAX_CLOSE_REASON_BYTES)
    }

    println("Native public WSS policy tests: $passed passed")
  }
}
