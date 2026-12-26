package dev.dshmobile.nativemod

/**
 * Plain-JVM regression for [PlatformTransportPolicy] and [PlatformGenerationGate].
 *
 * Run with `scripts/test-platform.ps1` (kotlinc + `java`, no Android device). It covers the portable
 * transport decisions only; the real socket / system-CA / system DNS / SNI / network-switch behaviour
 * lives in [PlatformApiTransport] and is A-04 / device-pending.
 */
internal object PlatformTransportPolicyTest {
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
      } catch (error: PlatformApiException) {
        check(error.code == code) { "expected $code but got ${error.code}: ${error.message}" }
        return
      }
      throw AssertionError("expected PlatformApiException($code)")
    }

    test("origin accepts a real https DNS FQDN and drops :443") {
      val resolved = PlatformTransportPolicy.parseOrigin("https://host.example.com:443")
      check(resolved.origin == "https://host.example.com") { resolved.origin }
      check(resolved.host == "host.example.com")
      check(resolved.port == 443)
      check(PlatformTransportPolicy.parseOrigin("HTTPS://GW.Example.COM").origin == "https://gw.example.com")
    }

    test("origin rejects plaintext, single-label, IP, and unsolicited loopback") {
      expectCode(PlatformApiException.INSECURE_TRANSPORT) { PlatformTransportPolicy.parseOrigin("http://gateway.example.com") }
      expectCode(PlatformApiException.INSECURE_TRANSPORT) { PlatformTransportPolicy.parseOrigin("https://gateway") }
      expectCode(PlatformApiException.INSECURE_TRANSPORT) { PlatformTransportPolicy.parseOrigin("https://100.64.1.2") }
      expectCode(PlatformApiException.INSECURE_TRANSPORT) { PlatformTransportPolicy.parseOrigin("http://127.0.0.1:8443") }
      val loop = PlatformTransportPolicy.parseOrigin("http://127.0.0.1:8443", allowLoopback = true)
      check(loop.origin == "http://127.0.0.1:8443") { loop.origin }
    }

    test("origin rejects userinfo, query, fragment and paths") {
      expectCode(PlatformApiException.ORIGIN_MISMATCH) { PlatformTransportPolicy.parseOrigin("https://user:pass@gw.example.com") }
      expectCode(PlatformApiException.ORIGIN_MISMATCH) { PlatformTransportPolicy.parseOrigin("https://gw.example.com?x=1") }
      expectCode(PlatformApiException.ORIGIN_MISMATCH) { PlatformTransportPolicy.parseOrigin("https://gw.example.com#f") }
      expectCode(PlatformApiException.ORIGIN_MISMATCH) { PlatformTransportPolicy.parseOrigin("https://gw.example.com/api") }
    }

    test("rejects private namespaces, trailing dot, extra port, invalid DNS and raw URL suffixes") {
      for (raw in listOf("https://ts.net", "https://node.TS.NET:443", "https://host.example.",
        "https://127.1", "https://K.example", "https://host.0xff", "https://host.example:8443", "https://host.example:",
        "https://host.example/", " https://host.example", "https://host.example?", "https://host.example#",
        "https://${"a".repeat(64)}.example")) {
        check(runCatching { PlatformTransportPolicy.parseOrigin(raw) }.exceptionOrNull() is PlatformApiException) { raw }
      }
    }

    test("origin equality compares normalised origins") {
      check(PlatformTransportPolicy.originsEqual("https://gw.example.com", "https://gw.example.com:443"))
      check(!PlatformTransportPolicy.originsEqual("https://gw.example.com", "https://other.example.com"))
      check(!PlatformTransportPolicy.originsEqual("https://gw.example.com", "not a url"))
    }

    test("trust endpoints must never carry a bearer credential") {
      expectCode(PlatformApiException.CREDENTIAL_LEAK) {
        PlatformTransportPolicy.planRequest(
          PlatformTransportPolicy.TRUST_KEYS_PATH, "GET", 0, true, credentialPresent = true,
        )
      }
      expectCode(PlatformApiException.CREDENTIAL_LEAK) {
        PlatformTransportPolicy.planRequest(
          PlatformTransportPolicy.TRUST_TIME_PATH, "POST", 2, true, credentialPresent = true,
        )
      }
      // The same request without a credential is allowed on a trust path.
      PlatformTransportPolicy.planRequest(PlatformTransportPolicy.TRUST_KEYS_PATH, "GET", 0, true, credentialPresent = false)
    }

    test("callers cannot smuggle authorization/cookie/host through extra headers") {
      for (name in listOf("authorization", "Cookie", "host", "content-length")) {
        expectCode(PlatformApiException.CREDENTIAL_LEAK) {
          PlatformTransportPolicy.planRequest("/api/v1/auth/login", "POST", 2, true, credentialPresent = false, headerNames = listOf(name))
        }
      }
    }

    test("path, method, body size and generation are validated") {
      expectCode(PlatformApiException.INVALID_REQUEST) {
        PlatformTransportPolicy.planRequest("/evil", "GET", 0, true, credentialPresent = false)
      }
      expectCode(PlatformApiException.INVALID_REQUEST) {
        PlatformTransportPolicy.planRequest("/api/v1/auth/login", "GET", 2, true, credentialPresent = false)
      }
      expectCode(PlatformApiException.INVALID_REQUEST) {
        PlatformTransportPolicy.planRequest(
          "/api/v1/auth/login", "POST", PlatformTransportPolicy.MAX_BODY_BYTES + 1, true, credentialPresent = false,
        )
      }
      expectCode(PlatformApiException.GENERATION_STALE) {
        PlatformTransportPolicy.planRequest("/api/v1/auth/login", "POST", 2, false, credentialPresent = false)
      }
      PlatformTransportPolicy.planRequest("/api/v1/auth/login", "POST", 2, true, credentialPresent = true)
    }

    test("headers: bearer becomes Authorization; GET has no content-type; no cookie ever") {
      val normal = PlatformTransportPolicy.buildHeaders("/api/v1/app/instances", "GET", true, "tok-1")
      check(normal["authorization"] == "Bearer tok-1") { normal.toString() }
      check(normal["accept"] == "application/json")
      check(!normal.containsKey("content-type"))
      check(!normal.containsKey("cookie"))

      val post = PlatformTransportPolicy.buildHeaders("/api/v1/auth/login", "POST", false, null)
      check(post["content-type"] == "application/json")
      check(!post.containsKey("authorization"))
    }

    test("generation gate fences all three fields and bumps invalidate old tokens") {
      val gate = PlatformGenerationGate("boot-x")
      val captured = gate.current()
      check(gate.accepts(captured))
      gate.bumpTask()
      check(!gate.accepts(captured)) { "task bump must invalidate a captured generation" }
      val afterTask = gate.current()
      check(!afterTask.matches(PlatformGeneration.create("boot-x", 0, 0)))
      gate.bumpConnection()
      check(!gate.accepts(afterTask)) { "connection bump must invalidate a captured generation" }
      val beforeAll = gate.current()
      gate.bumpAll()
      check(!gate.accepts(beforeAll)) { "bumpAll must invalidate a captured generation" }
      check(gate.accepts(gate.current())) { "a freshly captured generation must be current" }
    }

    test("generation gate: same triple matches, differing boot does not") {
      val a = PlatformGeneration.create("boot-y", 2, 3)
      check(a.matches(PlatformGeneration.create("boot-y", 2, 3)))
      check(!a.matches(PlatformGeneration.create("boot-y", 2, 4)))
      check(!a.matches(PlatformGeneration.create("boot-z", 2, 3)))
      val gate = PlatformGenerationGate("boot-y")
      check(!gate.accepts(PlatformGeneration.create("other", 0, 0)))
    }

    test("redirect classification covers the whole 3xx range") {
      check(PlatformTransportPolicy.isRedirect(300))
      check(PlatformTransportPolicy.isRedirect(302))
      check(PlatformTransportPolicy.isRedirect(399))
      check(!PlatformTransportPolicy.isRedirect(200))
      check(!PlatformTransportPolicy.isRedirect(400))
    }

    test("failure classification maps timeout, cancel and generic IO") {
      check(PlatformTransportPolicy.classifyFailure(java.net.SocketTimeoutException()).code == PlatformApiException.TIMEOUT)
      check(PlatformTransportPolicy.classifyFailure(javax.net.ssl.SSLHandshakeException("certificate")).code == PlatformApiException.INSECURE_TRANSPORT)
      check(PlatformTransportPolicy.classifyFailure(javax.net.ssl.SSLPeerUnverifiedException("host")).code == PlatformApiException.INSECURE_TRANSPORT)
      check(PlatformTransportPolicy.classifyFailure(java.io.InterruptedIOException()).code == PlatformApiException.CANCELLED)
      check(PlatformTransportPolicy.classifyFailure(java.io.IOException()).code == PlatformApiException.NETWORK)
    }

    println("Native platform transport policy tests: $passed passed")
  }
}
