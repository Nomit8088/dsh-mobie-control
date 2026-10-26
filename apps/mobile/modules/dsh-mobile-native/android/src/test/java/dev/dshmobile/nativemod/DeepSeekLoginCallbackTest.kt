package dev.dshmobile.nativemod

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketException
import java.net.URI
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/** Standalone JVM regression suite; intentionally needs neither Android nor JUnit. */
class DeepSeekLoginCallbackTest {
  companion object {
    @JvmStatic fun main(args: Array<String>) {
      val suite = DeepSeekLoginCallbackTest()
      val tests = listOf(
        suite::bindsLoopbackAndCompletesOnce,
        suite::badRequestsLeaveAttemptUsable,
        suite::enforcesRequestSizeLimits,
        suite::slowClientCannotExtendRequestDeadline,
        suite::cancelUnblocksAcceptAndIsIdempotent,
        suite::cancelUnblocksPartialRequest,
        suite::expiryUnblocksWaiterAndClosesPort,
        suite::expiryClosesPortWithoutWaiter,
        suite::onlyOneWaiterCanConsumeCallback,
        suite::concurrentStartHasExactlyOneWinner,
        suite::cancelRacingSuccessAlwaysTerminates,
        suite::validatesLifecycleAndState,
      )
      tests.forEach { test -> test(); println("PASS ${test.name}") }
      println("Native login callback regression: ${tests.size} passed")
    }
  }

  private val state = "native-test-state-0123456789"
  private val testCode = "test-only-authorization-value"

  private class Attempt(val callback: DeepSeekLoginCallback, val port: Int) : java.io.Closeable {
    override fun close() = callback.cancel()
  }

  private fun attempt(timeout: Long = 5000, requestTimeout: Int = 1000): Attempt {
    val callback = DeepSeekLoginCallback(timeout, requestTimeout)
    val redirect = callback.start(state)
    check(redirect.keys == setOf("redirectUri"))
    val uri = URI(redirect["redirectUri"] as String)
    check(uri.scheme == "http" && uri.host == "127.0.0.1" && uri.port in 1..65535)
    check(uri.path == "/oauth/callback" && uri.query == null && uri.fragment == null)
    return Attempt(callback, uri.port)
  }

  private fun waiter(attempt: Attempt): FutureTask<String> = FutureTask { attempt.callback.waitForCallback() }.also {
    Thread(it, "login-callback-test").apply { isDaemon = true; start() }
  }

  private fun socket(port: Int) = Socket().apply {
    connect(InetSocketAddress("127.0.0.1", port), 1000)
    soTimeout = 2000
  }

  private fun raw(port: Int, request: String): String = socket(port).use { client ->
    client.getOutputStream().write(request.toByteArray(Charsets.US_ASCII))
    client.getOutputStream().flush()
    val response = ByteArrayOutputStream()
    val buffer = ByteArray(1024)
    try {
      while (true) {
        val read = client.getInputStream().read(buffer)
        if (read < 0) break
        response.write(buffer, 0, read)
      }
    } catch (error: SocketException) {
      // Rejecting a large request can reset a socket with unread request bytes.
      if (response.size() == 0) throw error
    }
    response.toString("UTF-8")
  }

  private fun request(port: Int, target: String, extraHeaders: String = "", method: String = "GET"): String =
    raw(port, "$method $target HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n$extraHeaders\r\n")

  private fun validTarget(code: String = testCode) = "/oauth/callback?state=$state&code=$code"
  private fun assertStatus(response: String, status: Int) = check(response.startsWith("HTTP/1.1 $status ")) { "unexpected HTTP response status" }
  private fun assertFailure(code: String, block: () -> Unit) {
    try { block() } catch (error: DeepSeekLoginCallback.CallbackException) {
      check(error.code == code) { "unexpected callback error category" }
      check(!error.message.orEmpty().contains(testCode))
      return
    }
    error("expected callback error")
  }

  private fun assertWaitFailure(future: FutureTask<String>, code: String) {
    try { future.get(2, TimeUnit.SECONDS) } catch (error: ExecutionException) {
      check((error.cause as? DeepSeekLoginCallback.CallbackException)?.code == code)
      return
    }
    error("expected waiter failure")
  }

  private fun assertClosed(port: Int) {
    try { socket(port).use { } } catch (_: IOException) { return }
    error("listener port is still open")
  }

  fun bindsLoopbackAndCompletesOnce() = attempt().use { active ->
    val result = waiter(active)
    // Untrusted code is returned to the caller only, never interpolated into HTML.
    val response = request(active.port, validTarget("%3Cscript%3Einjection%3C%2Fscript%3E"))
    assertStatus(response, 200)
    check(result.get(2, TimeUnit.SECONDS) == "<script>injection</script>")
    check(response.contains("登录验证完成，请返回 App 继续。"))
    check(response.contains("Connection: close\r\n") && response.contains("Cache-Control: no-store\r\n"))
    check(!response.contains("injection") && !response.contains(state))
    val body = response.substringAfter("\r\n\r\n")
    val length = response.lineSequence().first { it.startsWith("Content-Length:") }.substringAfter(':').trim().toInt()
    check(body.toByteArray(Charsets.UTF_8).size == length)
    assertClosed(active.port)
    assertFailure("ERR_LOGIN_FINISHED") { active.callback.waitForCallback() }
    assertFailure("ERR_LOGIN_ALREADY_STARTED") { active.callback.start(state) }
  }

  fun badRequestsLeaveAttemptUsable() = attempt().use { active ->
    val result = waiter(active)
    val invalid = listOf(
      "/favicon.ico" to 404,
      "/oauth/callback/" to 404,
      "/oauth/%63allback?state=$state&code=$testCode" to 404,
      "/oauth/callback" to 400,
      "/oauth/callback?state=wrong&code=$testCode" to 400,
      "/oauth/callback?state=$state&code=" to 400,
      "/oauth/callback?state=$state&code=$testCode&code=duplicate" to 400,
      "/oauth/callback?state=$state&state=$state&code=$testCode" to 400,
      "/oauth/callback?state=$state&%73tate=$state&code=$testCode" to 400,
      "/oauth/callback?state=$state&error=access_denied" to 400,
      "/oauth/callback?state=$state&error=access_denied&code=$testCode" to 400,
      "/oauth/callback?state=$state&code=%" to 400,
      "/oauth/callback?state=$state&code=%C0%AF" to 400,
      "/oauth/callback?state=$state&code=%ED%A0%80" to 400,
      "/oauth/callback?state=$state&code=%00" to 400,
      "/oauth/callback?state=$state&code=%0D%0Ainjected" to 400,
      "/oauth/callback?state=$state&code=with+space" to 400,
      "/oauth/callback?state=$state&code=x#fragment" to 400,
      "/oauth/callback?state=$state&code=x&broken" to 400,
      "/oauth/callback?state=$state&code=${"x".repeat(4097)}" to 400,
    )
    invalid.forEach { (target, status) ->
      assertStatus(request(active.port, target), status)
      check(!result.isDone) { "invalid request consumed the attempt" }
    }
    listOf("Content-Length: 1\r\n", "Content-Length: 999999999999999999999\r\n",
      "Transfer-Encoding: chunked\r\n", "Content-Length: 0\r\nContent-Length: 0\r\n",
      "Host: evil.invalid\r\n", "Expect: 100-continue\r\n", "Bad Header: value\r\n").forEach { headers ->
      assertStatus(request(active.port, validTarget(), headers), 400)
    }
    assertStatus(request(active.port, validTarget(), method = "POST"), 400)
    assertStatus(raw(active.port, "GET ${validTarget()} HTTP/1.1\r\nHost: evil.invalid\r\n\r\n"), 400)
    assertStatus(raw(active.port, "GET ${validTarget()} HTTP/1.1\nHost: 127.0.0.1:${active.port}\n\n"), 400)
    assertStatus(request(active.port, validTarget(), "Content-Length: 0\r\n"), 200)
    check(result.get(2, TimeUnit.SECONDS) == testCode)
  }

  fun enforcesRequestSizeLimits() = attempt().use { active ->
    val result = waiter(active)
    assertStatus(request(active.port, "/" + "x".repeat(8300)), 400)
    assertStatus(request(active.port, validTarget(), "X-Fill: ${"x".repeat(16500)}\r\n"), 400)
    assertStatus(request(active.port, validTarget(), (1..65).joinToString("") { "X-$it: a\r\n" }), 400)
    assertStatus(request(active.port, validTarget()), 200)
    check(result.get(2, TimeUnit.SECONDS) == testCode)
  }

  fun slowClientCannotExtendRequestDeadline() = attempt(requestTimeout = 150).use { active ->
    val result = waiter(active)
    socket(active.port).use { slow ->
      slow.getOutputStream().write("GET /oauth/callback HTTP/1.1\r\nHost:".toByteArray())
      val response = slow.getInputStream().bufferedReader().readText()
      assertStatus(response, 400)
    }
    check(!result.isDone)
    assertStatus(request(active.port, validTarget()), 200)
    check(result.get(2, TimeUnit.SECONDS) == testCode)
  }

  fun cancelUnblocksAcceptAndIsIdempotent() = attempt().use { active ->
    val result = waiter(active)
    // A completed invalid request proves the waiter is accepting before cancellation.
    assertStatus(request(active.port, "/unrelated"), 404)
    active.callback.cancel()
    active.callback.cancel()
    assertWaitFailure(result, "ERR_LOGIN_CANCELLED")
    assertClosed(active.port)
  }

  fun cancelUnblocksPartialRequest() = attempt().use { active ->
    val result = waiter(active)
    socket(active.port).use { slow ->
      slow.getOutputStream().write("GET /oauth/callback HTTP/1.1\r\n".toByteArray())
      active.callback.cancel()
      assertWaitFailure(result, "ERR_LOGIN_CANCELLED")
    }
    assertClosed(active.port)
  }

  fun expiryUnblocksWaiterAndClosesPort() = attempt(timeout = 180).use { active ->
    val result = waiter(active)
    socket(active.port).use { slow ->
      slow.getOutputStream().write("GET /oauth/callback HTTP/1.1\r\n".toByteArray())
      assertWaitFailure(result, "ERR_LOGIN_TIMEOUT")
    }
    assertClosed(active.port)
  }

  fun expiryClosesPortWithoutWaiter() = attempt(timeout = 80).use { active ->
    Thread.sleep(160)
    assertClosed(active.port)
    assertFailure("ERR_LOGIN_TIMEOUT") { active.callback.waitForCallback() }
  }

  fun onlyOneWaiterCanConsumeCallback() = attempt().use { active ->
    val result = waiter(active)
    assertStatus(request(active.port, "/unrelated"), 404)
    assertFailure("ERR_LOGIN_ALREADY_WAITING") { active.callback.waitForCallback() }
    assertStatus(request(active.port, validTarget()), 200)
    check(result.get(2, TimeUnit.SECONDS) == testCode)
  }

  fun concurrentStartHasExactlyOneWinner() {
    val callback = DeepSeekLoginCallback()
    try {
      val attempts = (1..8).map {
        FutureTask {
          try { callback.start(state); true } catch (error: DeepSeekLoginCallback.CallbackException) {
            check(error.code == "ERR_LOGIN_ALREADY_STARTED"); false
          }
        }.also { task -> Thread(task).start() }
      }
      check(attempts.count { it.get(2, TimeUnit.SECONDS) } == 1)
    } finally { callback.cancel() }
  }

  fun cancelRacingSuccessAlwaysTerminates() {
    repeat(20) {
      attempt().use { active ->
        val result = waiter(active)
        val browser = FutureTask {
          try { request(active.port, validTarget()) } catch (_: IOException) { "" }
        }.also { Thread(it).start() }
        active.callback.cancel()
        try { check(result.get(2, TimeUnit.SECONDS) == testCode) } catch (error: ExecutionException) {
          check((error.cause as? DeepSeekLoginCallback.CallbackException)?.code == "ERR_LOGIN_CANCELLED")
        }
        browser.get(3, TimeUnit.SECONDS)
        assertClosed(active.port)
      }
    }
  }

  fun validatesLifecycleAndState() {
    val callback = DeepSeekLoginCallback()
    assertFailure("ERR_LOGIN_NOT_STARTED") { callback.waitForCallback() }
    listOf("", "a b", "line\n", "汉字", "x".repeat(1025)).forEach { bad ->
      try { callback.start(bad); error("expected invalid state rejection") } catch (_: IllegalArgumentException) { }
    }
    callback.cancel()
    assertFailure("ERR_LOGIN_CANCELLED") { callback.waitForCallback() }
    assertFailure("ERR_LOGIN_ALREADY_STARTED") { callback.start(state) }
  }
}
