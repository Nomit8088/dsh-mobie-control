package dev.dshmobile.nativemod

import org.json.JSONObject

private fun canonicalBytes(value: String, count: Int): Boolean =
  value.length == (count * 8 + 5) / 6 && Base64Url.encode(Base64Url.decode(value)) == value

private fun personalId(value: String) = value.length <= 128 && (canonicalBytes(value, 16) ||
  (value.substringBefore('_').matches(Regex("[a-z][a-z0-9]*")) && canonicalBytes(value.substringAfter('_'), 16)))

/** Only the outbound connect/open supplies the nonce. Never take identity fields from a rejection. */
internal class PersonalOpening(frame: JSONObject, private val kind: String) {
  val phoneNonce = frame.get("phoneNonce") as String
  private val bindingId = frame.get("bindingId") as String
  private val targetId = frame.get("targetId") as String

  init {
    require(frame.get("t") == "connect/open" && frame.get("v") == 1 && frame.get("kind") == kind)
    require(personalId(bindingId) && personalId(targetId) && canonicalBytes(phoneNonce, 32))
  }

  fun revocationText(target: PersonalTarget, binding: PersonalBinding): String {
    require(kind == target.kind && targetId == target.targetId && bindingId == binding.id)
    // The protocol's six fields are canonical ASCII. Android JSONObject escapes '/' differently from JS.
    return "cetus/personal/v1/revoked\n" +
      """{"bindingId":"${binding.id}","kind":"${target.kind}","phoneNonce":"$phoneNonce","pin":"${target.pin}","signKey":"${target.signKey}","targetId":"${target.targetId}"}"""
  }
}

internal class PersonalRevocation(val opening: PersonalOpening, private val signature: String, raw: String) {
  init {
    require(canonicalBytes(signature, 64))
    // Reject duplicate keys, extra fields and trailing JSON before authorizing destructive cleanup.
    val fields = raw.removeSurrounding("{", "}").split(',')
    require(fields.size == 3 && fields.toSet() == setOf("\"t\":\"connect/rejected\"", "\"code\":\"auth/binding-revoked\"", "\"revokedProof\":\"$signature\""))
  }

  fun check(target: PersonalTarget, binding: PersonalBinding, verifiedPin: String) {
    val text = try { opening.revocationText(target, binding) } catch (_: IllegalArgumentException) {
      throw PersonalTransportFailure("auth/invalid")
    }
    if (verifiedPin != target.pin || !SoftwareEd25519.verify(target.signKey, text, signature)) {
      throw PersonalTransportFailure("auth/invalid")
    }
  }
}

internal class PersonalEndpoint private constructor(val host: String, val port: Int, val vpn: Boolean, private val prefix: Int) {
  fun url(path: String): String {
    require((!vpn && path == "pair") || path == "workbench" || path == "bot")
    return "wss://$host:$port/personal/$path/v1"
  }

  fun address() = host.split('.').map { it.toInt().toByte() }.toByteArray()

  fun permitsVpnPrefix(bits: Int) = vpn && bits in prefix..32

  fun onLink(local: ByteArray, prefix: Int): Boolean {
    if (vpn || local.size != 4 || prefix !in this.prefix..31) return false
    fun ipv4(bytes: ByteArray) = bytes.fold(0) { acc, byte -> (acc shl 8) or (byte.toInt() and 255) }
    val from = ipv4(local)
    val to = ipv4(address())
    val mask = -1 shl (32 - prefix)
    return from != to && (from and mask) == (to and mask) &&
      (prefix == 31 || ((to and mask.inv()) != 0 && (to or mask) != -1))
  }

  companion object {
    private val endpoint = Regex("wss://([0-9.]{7,15}):([1-9][0-9]{0,4})/personal/pair/v1")
    fun parse(value: String): PersonalEndpoint {
      val (host, port) = requireNotNull(endpoint.matchEntire(value)).destructured
      return parseAddress(host, port.toInt(), false)
    }

    fun vpn(host: String, port: Int) = parseAddress(host, port, true)

    private fun parseAddress(host: String, port: Int, vpn: Boolean): PersonalEndpoint {
      require(host.length in 7..15 && port in 1..65535)
      val parts = host.split('.').map { requireNotNull(it.toIntOrNull()) }
      require(parts.size == 4 && parts.all { it in 0..255 } && parts.joinToString(".") == host)
      val bits = when {
        parts[0] == 10 -> 8
        parts[0] == 172 && parts[1] in 16..31 -> 12
        parts[0] == 192 && parts[1] == 168 -> 16
        vpn && parts[0] == 100 && parts[1] in 64..127 -> 10
        else -> throw IllegalArgumentException("invalid private address")
      }
      return PersonalEndpoint(host, port, vpn, bits)
    }
  }
}

internal data class SelectedVpn(val id: String, val revision: Long, val endpoint: PersonalEndpoint) {
  fun encode(): String = JSONObject().put("kind", "systemVpn").put("routeId", id).put("routeRev", revision)
    .put("host", endpoint.host).put("port", endpoint.port).toString()
}

/** Only a currently authenticated peer can offer an endpoint. Selection is separate from dialing. */
internal fun verifiedVpn(target: PersonalTarget, binding: PersonalBinding, text: String, proof: String,
                        routeId: String, connectionId: String, floor: Long): SelectedVpn {
  val prefix = "cetus/personal/v1/routes\n"
  require(text.length <= 8192 && text.startsWith(prefix) && canonicalBytes(proof, 64) && personalId(connectionId))
  require(SoftwareEd25519.verify(target.signKey, text, proof))
  val data = JSONObject(text.substring(prefix.length))
  require(data.length() == 9 && data.get("targetId") == target.targetId && data.get("kind") == target.kind &&
    data.get("signKey") == target.signKey && data.get("pin") == target.pin && data.get("connectionId") == connectionId &&
    data.get("bindingId") == binding.id && data.getLong("grantRev") == binding.grantRev)
  val revision = data.getLong("routeRev")
  require(revision in 1..9_007_199_254_740_991L && revision >= floor)
  val rows = data.getJSONArray("routes")
  require(rows.length() in 1..8)
  val ids = mutableSetOf<String>()
  val hosts = mutableSetOf<Triple<String, String, Int>>()
  var selected: SelectedVpn? = null
  for (i in 0 until rows.length()) {
    val row = rows.getJSONObject(i)
    val id = row.get("routeId") as String
    val kind = row.get("kind") as String
    val host = row.get("host") as String
    val port = row.get("port") as Int
    require(row.length() == 4 && personalId(id) && ids.add(id) && hosts.add(Triple(kind, host, port)))
    when (kind) {
      "systemVpn" -> {
        val endpoint = PersonalEndpoint.vpn(host, port)
        if (id == routeId) selected = SelectedVpn(id, revision, endpoint)
      }
      "lan" -> PersonalEndpoint.parse("wss://$host:$port/personal/pair/v1")
      else -> error("unsupported personal route")
    }
  }
  return requireNotNull(selected)
}

internal data class PersonalBinding(val endpoint: String, val id: String, val scopeHash: String, val grantRev: Long?) {
  fun validateUpdate(previous: PersonalBinding?) {
    if (previous == null) return require(grantRev == null)
    require(endpoint == previous.endpoint && id == previous.id)
    require((grantRev ?: 0) >= (previous.grantRev ?: 0))
    if (grantRev == previous.grantRev || (grantRev == 1L && previous.grantRev == null)) require(scopeHash == previous.scopeHash)
  }
}

internal data class PersonalTarget(val kind: String, val targetId: String, val signKey: String, val pin: String) {
  init {
    require((kind == "bot" || kind == "workbench") && personalId(targetId))
    require(canonicalBytes(signKey, 32) && canonicalBytes(pin, 32))
  }

  fun matches(data: JSONObject, deviceKey: String) = data.get("targetId") == targetId && data.get("kind") == kind &&
    data.get("deviceKey") == deviceKey && data.get("signKey") == signKey && data.get("pin") == pin

  /** Same scope as personal/cache.ts. An old draft may finish after the new grant is saved. */
  fun offlineScope(binding: PersonalBinding, deviceKey: String, owner: String): String {
    require(kind == "workbench" && personalId(owner) && binding.grantRev != null)
    val scope = """["$kind","$targetId","$owner","$deviceKey","${binding.id}",${binding.grantRev},"${binding.scopeHash}","$signKey","$pin"]"""
    return Base64Url.sha256Base64Url(scope.toByteArray(Charsets.UTF_8))
  }

  fun binding(raw: String, ref: String, deviceKey: String): PersonalBinding {
    require(raw.length <= 4096)
    val data = JSONObject(raw)
    require(data.length() == 11 && data.get("keyRef") == ref && matches(data, deviceKey))
    val name = data.get("name") as String
    require(name.isNotBlank() && name.codePointCount(0, name.length) <= 64 && !name.any(Char::isISOControl))
    val endpoint = data.get("endpoint") as String
    PersonalEndpoint.parse(endpoint)
    val id = data.get("bindingId") as String
    val hash = data.get("scopeHash") as String
    require(personalId(id) && canonicalBytes(hash, 32))
    val rev = when (val value = data.get("grantRev")) {
      JSONObject.NULL -> null
      is Int, is Long -> (value as Number).toLong().also { require(it in 1..9_007_199_254_740_991L) }
      else -> error("invalid grant revision")
    }
    return PersonalBinding(endpoint, id, hash, rev)
  }

  // The shared TS parser checks the full transcript. Preserve its exact canonical bytes for verification.
  fun checkProof(text: String, deviceKey: String, binding: PersonalBinding, flow: String) {
    require(flow == "pair" || flow == "connect")
    val domain = "cetus/personal/v1/$flow"
    require(text.length <= 16384 && text.startsWith("$domain/device\n") && text.endsWith("}}"))
    val body = text.substringAfter('\n')
    val data = JSONObject(body)
    val decision = data.get("decision")
    val proof = data.get("targetProof") as String
    require((decision == "allow" || decision == "deny") && canonicalBytes(proof, 64))
    val prefix = "{\"decision\":\"$decision\",\"targetProof\":\"$proof\","
    require(data.length() == 3 && body.startsWith(prefix + "\"transcript\":{"))
    val transcript = data.getJSONObject("transcript")
    require(matches(transcript, deviceKey) && transcript.get("flow") == flow && transcript.get("v") == 1 &&
      transcript.get("bindingId") == binding.id)
    if (flow == "pair") {
      require(binding.grantRev == null && transcript.get("path") == "/personal/pair/v1" && transcript.get("scopeHash") == binding.scopeHash)
    } else {
      require(decision == "allow" && transcript.get("path") == "/personal/$kind/v1" &&
        transcript.getLong("grantRev") >= (binding.grantRev ?: 1))
    }
    require(SoftwareEd25519.verify(signKey, "$domain/target\n{" + body.substring(prefix.length), proof))
  }
}
