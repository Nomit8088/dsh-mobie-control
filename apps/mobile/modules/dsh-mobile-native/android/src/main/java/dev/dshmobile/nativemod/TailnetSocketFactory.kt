package dev.dshmobile.nativemod

import java.io.DataInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import javax.net.SocketFactory

/** Native-only credentials. They never cross the Expo bridge. */
internal class TailnetRoute(
  val generation: Long,
  val port: Int,
  val username: String,
  val password: String,
  val isCurrent: () -> Boolean,
)

/** No system DNS lookup is needed to classify a tailnet address. */
internal fun isTailnetHost(value: String): Boolean {
  val host = value.removePrefix("[").removeSuffix("]").lowercase().trimEnd('.')
  if (host.endsWith(".ts.net") && host.length > 7) return true
  if (host.contains(':')) return host.startsWith("fd7a:115c:a1e0:")
  val octets = host.split('.')
  if (octets.size != 4) return false
  val bytes = octets.map { it.toIntOrNull() ?: return false }
  return bytes.all { it in 0..255 } && bytes[0] == 100 && bytes[1] in 64..127
}

/**
 * SOCKS5 authentication stays local to this socket, without a process-wide Authenticator.
 * OkHttp still owns the TLS handshake and checks the original bridge SPKI pin.
 */
internal class TailnetSocketFactory(private val route: TailnetRoute) : SocketFactory() {
  override fun createSocket(): Socket = TailnetSocket(route)
  override fun createSocket(host: String, port: Int): Socket = createSocket().apply {
    connect(InetSocketAddress.createUnresolved(host, port))
  }
  override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
    createSocket().apply { bind(InetSocketAddress(localHost, localPort)); connect(InetSocketAddress.createUnresolved(host, port)) }
  override fun createSocket(host: InetAddress, port: Int): Socket = createSocket(host.hostName, port)
  override fun createSocket(host: InetAddress, port: Int, localHost: InetAddress, localPort: Int): Socket =
    createSocket(host.hostName, port, localHost, localPort)
}

private class TailnetSocket(private val route: TailnetRoute) : Socket() {
  override fun connect(endpoint: SocketAddress) = connect(endpoint, 10_000)

  override fun connect(endpoint: SocketAddress, timeout: Int) {
    val destination = endpoint as? InetSocketAddress ?: throw IOException("Invalid network destination")
    val hostname = destination.hostString
    if (!isTailnetHost(hostname) || !route.isCurrent()) throw IOException("Network route is unavailable")
    val previousTimeout = soTimeout
    try {
      super.connect(InetSocketAddress("127.0.0.1", route.port), if (timeout > 0) timeout else 10_000)
      soTimeout = if (timeout > 0) timeout else 10_000
      val input = DataInputStream(getInputStream())
      val output = getOutputStream()
      output.write(byteArrayOf(5, 1, 2))
      output.flush()
      if (input.readUnsignedByte() != 5 || input.readUnsignedByte() != 2) throw IOException("Network proxy rejected authentication")
      val user = route.username.toByteArray(Charsets.UTF_8)
      val password = route.password.toByteArray(Charsets.UTF_8)
      if (user.isEmpty() || user.size > 255 || password.isEmpty() || password.size > 255) throw IOException("Invalid network proxy credentials")
      output.write(byteArrayOf(1, user.size.toByte()))
      output.write(user)
      output.write(password.size)
      output.write(password)
      output.flush()
      if (input.readUnsignedByte() != 1 || input.readUnsignedByte() != 0) throw IOException("Network proxy authentication failed")
      // Send the original name to tsnet. In particular, MagicDNS must not use Android DNS.
      val name = hostname.toByteArray(Charsets.US_ASCII)
      if (name.isEmpty() || name.size > 255) throw IOException("Invalid network destination")
      output.write(byteArrayOf(5, 1, 0, 3, name.size.toByte()))
      output.write(name)
      output.write(byteArrayOf((destination.port ushr 8).toByte(), destination.port.toByte()))
      output.flush()
      val version = input.readUnsignedByte()
      val result = input.readUnsignedByte()
      val reserved = input.readUnsignedByte()
      val type = input.readUnsignedByte()
      // The embedded SOCKS server uses reply 4 only when dialing an allowed target failed.
      if (version == 5 && reserved == 0 && type == 1 && result == 4) throw java.net.ConnectException("Tailnet target unavailable")
      if (version != 5 || result != 0 || reserved != 0) throw IOException("Network connection failed")
      val addressBytes = when (type) {
        1 -> 4
        4 -> 16
        3 -> input.readUnsignedByte()
        else -> throw IOException("Invalid network proxy response")
      }
      input.readFully(ByteArray(addressBytes + 2))
      if (!route.isCurrent()) throw IOException("Network route was retired")
      soTimeout = previousTimeout
    } catch (error: Throwable) {
      close()
      throw error
    }
  }
}
