package dev.dshmobile.nativemod

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.net.InetAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import okhttp3.Dns
import okhttp3.OkHttpClient
import org.json.JSONObject

internal data class PersonalRoute(val keyRef: String, val endpoint: PersonalEndpoint, val path: String, val pin: String,
                                  val changeAddress: Boolean = false)

/** Require a direct local route or the explicitly selected VPN, with no Internet validation requirement. */
internal data class PersonalNetwork(val network: Network, val name: String, val address: String, val prefix: Int) {
  companion object {
    fun select(manager: ConnectivityManager, endpoint: PersonalEndpoint): PersonalNetwork {
      val network = checkNotNull(manager.activeNetwork)
      val caps = checkNotNull(manager.getNetworkCapabilities(network))
      check(permits(caps, endpoint.vpn))
      val link = checkNotNull(manager.getLinkProperties(network))
      return resolve(network, link, endpoint)
    }

    fun permits(caps: NetworkCapabilities, vpn: Boolean): Boolean = if (vpn) {
      caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
    } else {
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
        !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
        (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
    }

    fun resolve(network: Network, link: android.net.LinkProperties, endpoint: PersonalEndpoint): PersonalNetwork {
      val name = checkNotNull(link.interfaceName)
      val remote = InetAddress.getByAddress(endpoint.address())
      check(link.linkAddresses.none { it.address == remote })
      val local = link.linkAddresses.first { if (endpoint.vpn) it.address.address.size == 4 else endpoint.onLink(it.address.address, it.prefixLength) }
      val routes = link.routes.filter { it.matches(remote) }
      val length = checkNotNull(routes.maxOfOrNull { it.destination.prefixLength })
      val best = routes.single { it.destination.prefixLength == length }
      check(!best.isDefaultRoute && best.`interface` == name)
      if (android.os.Build.VERSION.SDK_INT >= 33) check(best.type == android.net.RouteInfo.RTN_UNICAST)
      check(if (endpoint.vpn) endpoint.permitsVpnPrefix(length) else best.gateway?.isAnyLocalAddress != false)
      return PersonalNetwork(network, name, checkNotNull(local.address.hostAddress), length)
    }
  }
}

internal fun personalClient(endpoint: PersonalEndpoint, pin: String, sockets: SocketFactory, trust: PinnedTrustManager): OkHttpClient {
  val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
  return OkHttpClient.Builder()
    .socketFactory(sockets).sslSocketFactory(tls.socketFactory, trust)
    .hostnameVerifier { host, _ -> host == endpoint.host && trust.verifiedPeerSpkiB64 == pin }
    .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
    .dns(object : Dns {
      override fun lookup(hostname: String): List<InetAddress> {
        require(hostname == endpoint.host)
        return listOf(InetAddress.getByAddress(endpoint.address()))
      }
    })
    .connectTimeout(10, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS).writeTimeout(10, TimeUnit.SECONDS)
    .build()
}

/** The shared parser verifies the accepted proof and negotiated context before explicitly opening RPC. */
internal class PersonalFrames(val flow: String, private val path: String = "workbench") {
  private enum class Stage { OPEN, CHALLENGE, PROVE, ACCEPT, VERIFY, READY, REJECTED }
  private var stage = Stage.OPEN
  private var limit = 16 * 1024
  private var targetProof: String? = null
  private var connectionId: String? = null
  private var opening: PersonalOpening? = null
  var validUntil: Long? = null
    private set

  fun verifiedConnection(): String {
    check(stage == Stage.READY && !expired())
    return checkNotNull(connectionId)
  }

  fun expired() = validUntil?.let { System.currentTimeMillis() >= it } == true

  fun checkChallenge(text: String) {
    check(stage == Stage.PROVE && text.length <= limit && JSONObject(text.substringAfter('\n')).get("targetProof") == targetProof)
  }

  fun confirm(maxFrameBytes: Int) {
    check(flow == "connect" && stage == Stage.VERIFY && maxFrameBytes in 1024..1_048_576)
    limit = maxFrameBytes
    stage = Stage.READY
  }

  fun checkText(text: String, outgoing: Boolean): PersonalRevocation? {
    require(text.length in 1..limit && text.toByteArray().size <= limit)
    val frame = JSONObject(text)
    val type = frame.get("t") as String
    if (!outgoing && flow == "connect" && type == "connect/rejected") {
      if (frame.has("revokedProof")) {
        check(stage != Stage.REJECTED)
        stage = Stage.REJECTED
        return try { PersonalRevocation(checkNotNull(opening), frame.get("revokedProof") as String, text) }
        catch (_: Exception) { throw PersonalTransportFailure("auth/invalid") }
      }
      if (stage == Stage.VERIFY || stage == Stage.READY) throw PersonalTransportFailure("auth/invalid")
    }
    if (!outgoing && type == "$flow/rejected" && (stage == Stage.CHALLENGE || stage == Stage.ACCEPT || stage == Stage.PROVE)) {
      stage = Stage.REJECTED
      return null
    }
    when (stage) {
      Stage.OPEN -> {
        require(outgoing && type == "$flow/open")
        if (flow == "connect") opening = PersonalOpening(frame, path)
        stage = Stage.CHALLENGE
      }
      Stage.CHALLENGE -> {
        require(!outgoing && type == "$flow/challenge")
        targetProof = frame.get("proof") as String
        stage = Stage.PROVE
      }
      Stage.PROVE -> {
        require(outgoing && type == if (flow == "pair") "pair/confirm" else "connect/prove")
        stage = Stage.ACCEPT
      }
      Stage.ACCEPT -> {
        require(!outgoing && type == "$flow/accepted")
        if (flow == "connect") {
          connectionId = frame.get("connectionId") as String
          val context = frame.optJSONObject("context")
          if (context?.has("validUntil") == true) validUntil = context.getLong("validUntil")
        }
        stage = Stage.VERIFY
      }
      Stage.READY -> require(if (outgoing) type == "req" else type in if (path == "bot") botInbound else workbenchInbound)
      else -> error("personal handshake incomplete")
    }
    return null
  }

  private companion object {
    val workbenchInbound = setOf("res", "event", "assistant", "sub_end", "pending_on_host", "approval/request", "question/request", "interaction/closed")
    val botInbound = setOf("res", "bot/turn/delta", "bot/turn/terminal")
  }
}
