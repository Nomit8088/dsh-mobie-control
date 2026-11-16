package dev.dshmobile.nativemod

import java.io.DataInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

object TailnetSocketFactoryTest {
  @JvmStatic fun main(args: Array<String>) {
    check(isTailnetHost("100.64.0.1"))
    check(isTailnetHost("100.127.255.254"))
    check(isTailnetHost("fd7a:115c:a1e0::1"))
    check(isTailnetHost("computer.tailabc.ts.net"))
    listOf("100.63.1.1", "100.128.0.1", "100.64.0.999", "192.168.1.1", "localhost", "example.com", "fd7a:115c:a1e1::1").forEach { check(!isTailnetHost(it)) }
    successfulAuthenticatedTunnelPreservesHostname()
    authenticationFailureClosesSocket()
    retiredRouteCannotConnect()
    lateAuthenticationCannotReviveRetiredRoute()
    stalledProxyHasBoundedWait()
    queuedStartCannotUndoPause()
    resumedNodeCannotReviveOldRoute()
    interruptedSessionDoesNotAutoResume()
    println("Native tailnet socket regression: 9 passed")
  }

  private fun interruptedSessionDoesNotAutoResume() {
    // 0.6.3 persisted enabled before entering JNI, without any crash marker.
    check(!TailnetRecoveryState(true, false, false).resume)
    check(TailnetRecoveryState(true, false, false).interrupted)
    // Abrupt process death at any point while the SDK is active must remain recoverable.
    check(!TailnetRecoveryState(true, true, true).resume)
    check(TailnetRecoveryState(true, true, true).interrupted)
    check(!TailnetRecoveryState(false, false, true).resume)
    check(!TailnetRecoveryState(false, false, true).interrupted)
    check(TailnetRecoveryState(true, false, true).resume)
  }

  private fun testProxy(action: (DataInputStream, java.io.OutputStream) -> Unit, client: (Int) -> Unit) {
    ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { listener ->
      listener.soTimeout = 3000
      val done = CompletableFuture<Unit>()
      val worker = Thread {
        try {
          listener.accept().use { socket ->
            socket.soTimeout = 3000
            action(DataInputStream(socket.getInputStream()), socket.getOutputStream())
          }
          done.complete(Unit)
        } catch (error: Throwable) { done.completeExceptionally(error) }
      }.apply { isDaemon = true; start() }
      try { client(listener.localPort); done.get(4, TimeUnit.SECONDS) }
      finally { listener.close(); worker.join(1000) }
    }
  }

  private fun authenticate(input: DataInputStream, output: java.io.OutputStream) {
    val greeting = ByteArray(3).also(input::readFully)
    check(greeting.contentEquals(byteArrayOf(5, 1, 2)))
    output.write(byteArrayOf(5, 2)); output.flush()
    check(input.readUnsignedByte() == 1)
    val user = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
    val password = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.UTF_8)
    check(user == "test-user" && password == "test-password")
  }

  private fun route(port: Int, current: () -> Boolean = { true }) = TailnetRoute(1, port, "test-user", "test-password", current)
  private fun throwsIo(action: () -> Unit) {
    try { action() } catch (_: IOException) { return }
    error("Expected IOException")
  }

  private fun successfulAuthenticatedTunnelPreservesHostname() {
    testProxy({ input, output ->
      authenticate(input, output)
      output.write(byteArrayOf(1, 0)); output.flush()
      check(input.readUnsignedByte() == 5 && input.readUnsignedByte() == 1 && input.readUnsignedByte() == 0 && input.readUnsignedByte() == 3)
      val name = ByteArray(input.readUnsignedByte()).also(input::readFully).toString(Charsets.US_ASCII)
      check(name == "computer.tailabc.ts.net")
      check(input.readUnsignedShort() == 3780)
      output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 1)); output.write("bridge".toByteArray()); output.flush()
    }) { port ->
      // Mirrors the synthetic DNS result used by the actual OkHttp client.
      val address = InetAddress.getByAddress("computer.tailabc.ts.net", byteArrayOf(127, 0, 0, 1))
      TailnetSocketFactory(route(port)).createSocket().use { socket ->
        socket.connect(InetSocketAddress(address, 3780), 1000)
        check(String(socket.getInputStream().readNBytes(6)) == "bridge")
      }
    }
  }

  private fun authenticationFailureClosesSocket() {
    testProxy({ input, output ->
      authenticate(input, output)
      output.write(byteArrayOf(1, 1)); output.flush()
      check(input.read() == -1)
    }) { port ->
      val socket = TailnetSocketFactory(route(port)).createSocket()
      throwsIo { socket.connect(InetSocketAddress.createUnresolved("100.108.51.18", 3780), 1000) }
      check(socket.isClosed)
    }
  }

  private fun retiredRouteCannotConnect() {
    val socket = TailnetSocketFactory(route(1) { false }).createSocket()
    socket.use { throwsIo { it.connect(InetSocketAddress.createUnresolved("100.108.51.18", 3780), 100) } }
  }

  private fun lateAuthenticationCannotReviveRetiredRoute() {
    val current = java.util.concurrent.atomic.AtomicBoolean(true)
    testProxy({ input, output ->
      authenticate(input, output)
      current.set(false)
      output.write(byteArrayOf(1, 0)); output.flush()
      input.readNBytes(5).also { check(it[0].toInt() == 5) }
      input.readNBytes("100.108.51.18".length + 2)
      output.write(byteArrayOf(5, 0, 0, 1, 127, 0, 0, 1, 0, 1)); output.flush()
      check(input.read() == -1)
    }) { port ->
      val socket = TailnetSocketFactory(route(port) { current.get() }).createSocket()
      throwsIo { socket.connect(InetSocketAddress.createUnresolved("100.108.51.18", 3780), 1000) }
      check(socket.isClosed)
    }
  }

  private fun queuedStartCannotUndoPause() {
    val gate = TailnetIntentGate()
    val start = gate.issue(false)
    val pause = gate.issue(true)
    check(!gate.resume(start) && !gate.latest(start))
    check(gate.paused && gate.latest(pause))
  }

  private fun resumedNodeCannotReviveOldRoute() {
    val gate = TailnetIntentGate()
    val start = gate.issue(false)
    check(gate.resume(start))
    val capturedRetirement = gate.retirement
    gate.issue(true)
    val restart = gate.issue(false)
    check(gate.resume(restart) && !gate.paused)
    check(gate.retirement != capturedRetirement)
  }

  private fun stalledProxyHasBoundedWait() {
    testProxy({ input, _ ->
      check(input.readNBytes(3).size == 3)
      check(input.read() == -1)
    }) { port ->
      val socket = TailnetSocketFactory(route(port)).createSocket()
      throwsIo { socket.connect(InetSocketAddress.createUnresolved("100.108.51.18", 3780), 100) }
      check(socket.isClosed)
    }
  }
}
