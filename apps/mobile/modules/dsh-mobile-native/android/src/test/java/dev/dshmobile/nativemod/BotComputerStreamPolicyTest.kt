package dev.dshmobile.nativemod

/**
 * Plain-JVM regression for [BotComputerStreamPolicy] and [PlatformGenerationGate] integration.
 */
internal object BotComputerStreamPolicyTest {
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
      } catch (error: BotComputerStreamException) {
        check(error.code == code) { "expected $code but got ${error.code}: ${error.message}" }
        return
      }
      throw AssertionError("expected BotComputerStreamException($code)")
    }

    test("accepts canonical Tailnet IPv4, IPv6, and MagicDNS wss://.../computer/v1/stream URLs") {
      val ipv4 = BotComputerStreamPolicy.parseStreamUrl("wss://100.102.47.126:8790/computer/v1/stream")
      check(ipv4.url == "wss://100.102.47.126:8790/computer/v1/stream")
      check(ipv4.host == "100.102.47.126")
      check(ipv4.port == 8790)
      check(ipv4.path == "/computer/v1/stream")

      val lowBound = BotComputerStreamPolicy.parseStreamUrl("wss://100.64.0.1:443/computer/v1/stream")
      check(lowBound.host == "100.64.0.1" && lowBound.port == 443)

      val highBound = BotComputerStreamPolicy.parseStreamUrl("wss://100.127.255.254:65535/computer/v1/stream")
      check(highBound.host == "100.127.255.254" && highBound.port == 65535)

      val magicDns = BotComputerStreamPolicy.parseStreamUrl("wss://mac-mini.tail1234.ts.net:9443/computer/v1/stream")
      check(magicDns.host == "mac-mini.tail1234.ts.net" && magicDns.port == 9443)

      val ipv6 = BotComputerStreamPolicy.parseStreamUrl("wss://[fd7a:115c:a1e0::1]:8790/computer/v1/stream")
      check(ipv6.host == "fd7a:115c:a1e0::1" && ipv6.port == 8790)
    }

    test("rejects plaintext, public DNS, LAN, loopback, wildcard, and out-of-range Tailnet IPs") {
      for (insecure in listOf(
        "ws://100.102.47.126:8790/computer/v1/stream",
        "https://100.102.47.126:8790/computer/v1/stream",
        "http://100.102.47.126:8790/computer/v1/stream",
        "wss://127.0.0.1:8790/computer/v1/stream",
        "wss://localhost:8790/computer/v1/stream",
        "wss://0.0.0.0:8790/computer/v1/stream",
        "wss://192.168.1.20:8790/computer/v1/stream",
        "wss://10.0.0.5:8790/computer/v1/stream",
        "wss://172.16.0.5:8790/computer/v1/stream",
        "wss://8.8.8.8:8790/computer/v1/stream",
        "wss://100.63.255.255:8790/computer/v1/stream",
        "wss://100.128.0.1:8790/computer/v1/stream",
        "wss://100.064.0.1:8790/computer/v1/stream",
        "wss://mac.example.com:8790/computer/v1/stream",
        "wss://mac.local:8790/computer/v1/stream",
        "wss://MAC-MINI.tail1234.ts.net:8790/computer/v1/stream",
        "wss://[::1]:8790/computer/v1/stream",
        "wss://[fe80::1]:8790/computer/v1/stream",
      )) {
        expectCode(BotComputerStreamException.INSECURE_TRANSPORT) {
          BotComputerStreamPolicy.parseStreamUrl(insecure)
        }
      }
    }

    test("rejects missing/bad port, userinfo, query, fragment, whitespace, and non-standard paths") {
      for (invalid in listOf(
        "",
        "wss://100.102.47.126/computer/v1/stream",
        "wss://100.102.47.126:0/computer/v1/stream",
        "wss://100.102.47.126:65536/computer/v1/stream",
        "wss://100.102.47.126:08790/computer/v1/stream",
        "wss://user:pass@100.102.47.126:8790/computer/v1/stream",
        "wss://100.102.47.126:8790/computer/v1/stream?ticket=abc",
        "wss://100.102.47.126:8790/computer/v1/stream#frag",
        "wss://100.102.47.126:8790/computer/v1/stream/",
        "wss://100.102.47.126:8790/bot/v1",
        "wss://100.102.47.126:8790/mobile/v3",
        " wss://100.102.47.126:8790/computer/v1/stream",
        "wss://100.102.47.126:8790/computer/v1/stream\\bad",
        "wss://[fd7a:115c:a1e0::1]/computer/v1/stream",
      )) {
        expectCode(BotComputerStreamException.INVALID_URL) {
          BotComputerStreamPolicy.parseStreamUrl(invalid)
        }
      }
    }

    test("validates 43-char base64url SPKI pin, sessionId, ticket, and native auth first frame") {
      val validPin = "A".repeat(43)
      check(BotComputerStreamPolicy.validateSpkiPin(validPin) == validPin)
      check(BotComputerStreamPolicy.validateSpkiPin("aB0_-".repeat(8) + "abc") == "aB0_-".repeat(8) + "abc")

      for (badPin in listOf("", "A".repeat(42), "A".repeat(44), "A".repeat(42) + "=", "A".repeat(42) + "+", "A".repeat(42) + "/")) {
        expectCode(BotComputerStreamException.INVALID_ARGUMENT) {
          BotComputerStreamPolicy.validateSpkiPin(badPin)
        }
      }

      val sid = "cs_0123456789abcdef-._:"
      val ticket = "t".repeat(43)
      check(BotComputerStreamPolicy.validateSessionId(sid) == sid)
      check(BotComputerStreamPolicy.validateTicket(ticket) == ticket)

      for (badSid in listOf("", "bad space", "bad\"quote", "s".repeat(129))) {
        expectCode(BotComputerStreamException.INVALID_ARGUMENT) {
          BotComputerStreamPolicy.validateSessionId(badSid)
        }
      }
      for (badTicket in listOf("", "short_ticket", "bad/slash".repeat(6), "t".repeat(257))) {
        expectCode(BotComputerStreamException.INVALID_ARGUMENT) {
          BotComputerStreamPolicy.validateTicket(badTicket)
        }
      }

      val authFrame = BotComputerStreamPolicy.buildUpstreamAuthFrame(sid, ticket)
      check(authFrame == """{"t":"auth","sessionId":"$sid","ticket":"$ticket"}""")
    }

    test("enforces loopback Host header, single-use 256-bit bootstrap nonce, and session cookie") {
      check(BotComputerStreamPolicy.isAllowedLocalHostHeader("127.0.0.1:45678", 45678))
      check(!BotComputerStreamPolicy.isAllowedLocalHostHeader("127.0.0.1:45679", 45678))
      check(!BotComputerStreamPolicy.isAllowedLocalHostHeader("localhost:45678", 45678))
      check(!BotComputerStreamPolicy.isAllowedLocalHostHeader("100.102.47.126:45678", 45678))
      check(!BotComputerStreamPolicy.isAllowedLocalHostHeader(null, 45678))
      check(!BotComputerStreamPolicy.isAllowedLocalHostHeader("127.0.0.1:0", 0))

      val nonce = "N".repeat(43)
      check(BotComputerStreamPolicy.validateBootstrapNonce(nonce))
      check(!BotComputerStreamPolicy.validateBootstrapNonce("short"))
      check(!BotComputerStreamPolicy.validateBootstrapNonce("N".repeat(42) + "="))
      check(BotComputerStreamPolicy.isSingleUseBootstrapMatch(nonce.toByteArray(Charsets.US_ASCII), nonce))
      check(!BotComputerStreamPolicy.isSingleUseBootstrapMatch(nonce.toByteArray(Charsets.US_ASCII), "X".repeat(43)))
      val zeroed = nonce.toByteArray(Charsets.US_ASCII).also { it.fill(0) }
      check(!BotComputerStreamPolicy.isSingleUseBootstrapMatch(zeroed, nonce))

      val cookie = "C".repeat(43)
      val headers = listOf("Host" to "127.0.0.1:45678", "Cookie" to "other=1; __cetus_bot_computer=$cookie")
      check(BotComputerStreamPolicy.verifyLocalCookie(cookie.toByteArray(Charsets.US_ASCII), headers))
      check(!BotComputerStreamPolicy.verifyLocalCookie("Z".repeat(43).toByteArray(Charsets.US_ASCII), headers))
      check(!BotComputerStreamPolicy.verifyLocalCookie(cookie.toByteArray(Charsets.US_ASCII), listOf("Host" to "127.0.0.1:45678")))

      check(BotComputerStreamPolicy.isAllowedLocalPath("/"))
      check(BotComputerStreamPolicy.isAllowedLocalPath(BotComputerStreamPolicy.AUTH_PATH))
      check(BotComputerStreamPolicy.isAllowedLocalPath(BotComputerStreamPolicy.LOCAL_STREAM_PATH))
      check(!BotComputerStreamPolicy.isAllowedLocalPath("/etc/passwd"))
      check(!BotComputerStreamPolicy.isAllowedLocalPath("/__cetus_preview_auth"))
    }

    test("validates WebSocket upgrade headers, CSP lock, close code passthrough, and generation gate") {
      val goodHeaders = listOf(
        "Upgrade" to "websocket",
        "Connection" to "keep-alive, Upgrade",
        "Sec-WebSocket-Version" to "13",
        "Sec-WebSocket-Key" to "dGhlIHNhbXBsZSBub25jZQ==",
      )
      check(BotComputerStreamPolicy.extractValidWebSocketKey("GET", goodHeaders) == "dGhlIHNhbXBsZSBub25jZQ==")
      check(BotComputerStreamPolicy.extractValidWebSocketKey("POST", goodHeaders) == null)
      check(BotComputerStreamPolicy.extractValidWebSocketKey("GET", goodHeaders.filterNot { it.first == "Sec-WebSocket-Key" }) == null)

      val csp = BotComputerStreamPolicy.buildContentSecurityPolicy(45678)
      check(csp.contains("default-src 'none'"))
      check(csp.contains("connect-src ws://127.0.0.1:45678"))
      check(!csp.contains("https://"))

      // Preserve application close codes (4001, 4003, 4008, 4009) intact; sanitize forbidden wire codes.
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(4001) == 4001)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(4003) == 4003)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(4008) == 4008)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(4009) == 4009)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(1000) == 1000)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(1006) == 1011)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(1005) == 1011)
      check(BotComputerStreamPolicy.sanitizeWireCloseCode(1015) == 1011)
      check(BotComputerStreamPolicy.safeCloseReason("退权".repeat(40)).toByteArray(Charsets.UTF_8).size <= 123)

      val gate = PlatformGenerationGate("boot-computer-1")
      val gen = gate.current()
      check(gate.accepts(gen))
      gate.bumpConnection()
      check(!gate.accepts(gen))
      val gen2 = gate.current()
      gate.bumpAll()
      check(!gate.accepts(gen2))
    }

    test("parses 17B big-endian video frame header and builds clamped low-FPS mode frame for inline snapshots") {
      check(BotComputerStreamPolicy.buildModeFpsFrame(1) == """{"t":"mode","fps":1}""")
      check(BotComputerStreamPolicy.buildModeFpsFrame(0) == """{"t":"mode","fps":1}""")
      check(BotComputerStreamPolicy.buildModeFpsFrame(999) == """{"t":"mode","fps":30}""")

      val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x01, 0x02)
      val packet = ByteArray(17 + jpeg.size)
      packet[0] = 0x01
      // seq = 42 (uint32BE)
      packet[1] = 0; packet[2] = 0; packet[3] = 0; packet[4] = 42
      // tsMs = 1_735_000_123_456.0 (float64BE)
      val tsBits = java.lang.Double.doubleToRawLongBits(1_735_000_123_456.0)
      for (i in 0 until 8) {
        packet[5 + i] = ((tsBits ushr ((7 - i) * 8)) and 0xFFL).toByte()
      }
      // width = 1280 (0x0500), height = 800 (0x0320)
      packet[13] = 0x05; packet[14] = 0x00
      packet[15] = 0x03; packet[16] = 0x20
      System.arraycopy(jpeg, 0, packet, 17, jpeg.size)

      val parsed = BotComputerStreamPolicy.parseVideoFrameHeader(packet)
      check(parsed != null)
      check(parsed!!.seq == 42L)
      check(parsed.timestampMs == 1_735_000_123_456.0)
      check(parsed.width == 1280)
      check(parsed.height == 800)
      check(parsed.jpegOffset == 17)
      check(parsed.jpegLength == jpeg.size)

      // Rejects truncated packet, wrong frame type, zero dimensions
      check(BotComputerStreamPolicy.parseVideoFrameHeader(packet.copyOf(17)) == null)
      val wrongType = packet.copyOf().also { it[0] = 0x02 }
      check(BotComputerStreamPolicy.parseVideoFrameHeader(wrongType) == null)
      val zeroWidth = packet.copyOf().also { it[13] = 0; it[14] = 0 }
      check(BotComputerStreamPolicy.parseVideoFrameHeader(zeroWidth) == null)
    }

    println("Native bot computer stream policy tests: $passed passed")
  }
}
