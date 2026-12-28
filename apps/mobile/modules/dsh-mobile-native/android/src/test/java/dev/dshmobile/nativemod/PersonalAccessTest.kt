package dev.dshmobile.nativemod

import java.net.Proxy
import javax.net.SocketFactory
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PersonalAccessTest {
  private val ref = "a".repeat(32)
  private val key = Base64Url.encode(ByteArray(32) { 2 })
  private val pin = Base64Url.encode(ByteArray(32) { 3 })
  private val targetId = "t_" + Base64Url.encode(ByteArray(16))
  private val endpoint = "wss://192.168.1.2:3782/personal/pair/v1"
  private fun open(kind: String = "workbench", nonce: String = key) =
    """{"t":"connect/open","v":1,"kind":"$kind","targetId":"$targetId","bindingId":"$targetId","phoneNonce":"$nonce","caps":["personal/operation/get"]}"""

  @Test fun namesCannotAliasAnExistingManagedKeyOrOtherTarget() {
    val managed = identityNames(null)
    assertEquals("dsh_mobile_device_identity", managed.preferences)
    assertEquals("dsh_mobile_device_ed25519_v1", managed.signing)
    assertEquals("dsh_mobile_device_seed_wrap_v1", managed.wrapping)
    val names = listOf(managed, identityNames(ref), identityNames("b".repeat(32)))
    assertEquals(9, names.flatMap { listOf(it.signing, it.wrapping, it.preferences) }.toSet().size)
    listOf("", "../", managed.signing, ref.uppercase(), ref + ".xml").forEach { bad ->
      assertThrows(IllegalArgumentException::class.java) { identityNames(bad) }
    }
  }

  @Test fun personalItemsCannotReplaceKeysBindingsOrRouteState() {
    listOf("operations", "offline", "unbind").forEach { validatePersonalItem(it, "{}") }
    for (bad in listOf("deviceKey", "binding", "vpn", "schema", "revoked", "cetus.active.v1", "other/operations")) {
      assertThrows(Exception::class.java) { validatePersonalItem(bad, null) }
      assertThrows(Exception::class.java) { validatePersonalItem(bad, "true") }
    }
    assertThrows(Exception::class.java) { validatePersonalItem("unbind", "文".repeat(1400)) }
  }

  @Test fun personalIdentityShowsOnlyThePersistedBooleanRevocationMarker() {
    val device = DeviceIdentity("device", key, "software-ed25519-keystore-wrapped")
    val envelope = JSONObject().put("unbind", "{\"revoked\":true}").put("code", "auth/binding-revoked")
      .put("revokedProof", "untrusted").put("offline", "private")
    val expected = device.toNativeMap() + ("keyRef" to ref)
    assertEquals(expected + ("revoked" to false), envelope.personalIdentitySummary(device, ref))
    assertFalse(envelope.has("revoked"))
    for (bad in listOf("true", 1, false, JSONObject.NULL)) {
      val corrupt = JSONObject().put("revoked", bad)
      assertThrows(IllegalStateException::class.java) { corrupt.personalIdentitySummary(device, ref) }
    }
    envelope.eraseRevokedAccess()
    val persisted = JSONObject(envelope.toString())
    assertEquals(expected + ("revoked" to true), persisted.personalIdentitySummary(device, ref))
    assertEquals(false, JSONObject().personalIdentitySummary(device, "b".repeat(32))["revoked"])
  }

  @Test fun directoryKeepsUnreadableReferencesSeparateFromUnpairedAndUsableOnes() {
    val broken = "b".repeat(32)
    val unpaired = "c".repeat(32)
    val interrupted = "d".repeat(32)
    fun name(id: String) = "cetus_personal_v1_${id}_identity_data.json"
    val files = arrayOf(name(broken), name(broken) + ".bak", name(interrupted) + ".new", name(ref), name(unpaired),
      name("invalid"), name(ref.uppercase()), "../" + name(broken), name(ref) + ".lock", "dsh-mobile-platform-secrets.json")
    val reads = mutableListOf<String>()
    val refs = personalBindingRefs(files) { id ->
      reads.add(id)
      when (id) {
        broken -> throw IdentityStorageException("missing identity")
        interrupted -> throw java.io.IOException("pending write")
        unpaired -> false
        ref -> true
        else -> throw AssertionError("invalid filename reached the identity store")
      }
    }
    assertEquals(listOf(ref, broken, interrupted), refs)
    assertEquals(listOf(broken, interrupted, ref, unpaired), reads)
    assertThrows(IllegalStateException::class.java) { personalBindingRefs(null) { error("no directory") } }
    assertTrue(personalBindingRefs(emptyArray()) { error("no entries") }.isEmpty())
  }

  @Test fun listingAReferenceCannotRecoverAMissingKeyOrBorrowAnotherIdentity() {
    val device = DeviceIdentity("device", key, "software-ed25519-keystore-wrapped")
    val data = JSONObject().put("schema", 1).put("keyRef", ref).put("deviceKey", key)
    val other = "b".repeat(32)
    val before = data.toString()
    val listed = personalBindingRefs(arrayOf("cetus_personal_v1_${other}_identity_data.json")) {
      data.checkPersonalIdentity(it, device)
      false
    }
    assertEquals(listOf(other), listed)
    assertThrows(IllegalStateException::class.java) { data.checkPersonalIdentity(listed.single(), device) }
    assertThrows(IllegalStateException::class.java) { data.checkPersonalIdentity(ref, null) }
    assertThrows(IllegalStateException::class.java) { data.checkPersonalIdentity(ref, device.copy(publicKeyB64url = pin)) }
    assertSame(device, data.checkPersonalIdentity(ref, device))
    assertEquals(before, data.toString())
  }

  @Test fun strictRawLanEndpointAndDerivedPathsOnly() {
    for (host in listOf("10.0.0.1", "172.16.0.1", "172.31.255.10", "192.168.1.2")) {
      val parsed = PersonalEndpoint.parse("wss://$host:65535/personal/pair/v1")
      assertEquals("wss://$host:65535/personal/bot/v1", parsed.url("bot"))
      assertEquals("wss://$host:65535/personal/workbench/v1", parsed.url("workbench"))
    }
    val badHosts = listOf("192.168.001.2", "127.0.0.1", "0.0.0.0", "100.64.0.1", "169.254.169.254", "[::1]",
      "172.15.0.1", "172.32.0.1", "10.256.1.1", "8.8.8.8", "192.168.1.2@10.0.0.1", "name.local")
    for (bad in badHosts.map { endpoint.replace("192.168.1.2", it) } + listOf(endpoint + "?x", endpoint + "#", endpoint + "/",
      endpoint.replace(":3782", ":00"), endpoint.replace(":3782", ":65536"), endpoint.replace("wss:", "ws:"),
      endpoint.replace("pair", "workbench"), endpoint.replace("pair", "a/../pair"), endpoint.replace("pair", "pa%69r"))) {
      assertThrows(IllegalArgumentException::class.java) { PersonalEndpoint.parse(bad) }
    }
  }

  @Test fun routeRequiresDirectPrivateSubnetAndExcludesSelfAndBroadcast() {
    val peer = PersonalEndpoint.parse(endpoint)
    assertTrue(peer.onLink(byteArrayOf(-64, -88, 1, 3), 24))
    assertFalse(peer.onLink(byteArrayOf(-64, -88, 1, 2), 24))
    assertFalse(peer.onLink(byteArrayOf(-64, -88, 2, 3), 24))
    assertFalse(peer.onLink(byteArrayOf(-64, -88, 1, 3), 0))
    assertFalse(PersonalEndpoint.parse(endpoint.replace("1.2:", "1.255:")).onLink(byteArrayOf(-64, -88, 1, 3), 24))
  }

  @Test fun vpnOnlyTakesExplicitPrivatePrefixesAndNeverBecomesAPairingEndpoint() {
    for ((host, minimum) in listOf("100.64.0.1" to 10, "100.127.255.254" to 10, "10.1.2.3" to 8,
        "172.16.0.1" to 12, "192.168.0.1" to 16)) {
      val vpn = PersonalEndpoint.vpn(host, 443)
      assertTrue(vpn.permitsVpnPrefix(minimum))
      assertTrue(vpn.permitsVpnPrefix(32))
      assertFalse(vpn.permitsVpnPrefix(minimum - 1))
      assertFalse(vpn.permitsVpnPrefix(0))
      assertThrows(Exception::class.java) { vpn.url("pair") }
    }
    for (bad in listOf("100.63.255.255", "100.128.0.0", "100.064.0.1", "8.8.8.8", "0.0.0.0", "[::1]", "localhost", "example.ts.net")) {
      assertThrows(Exception::class.java) { PersonalEndpoint.vpn(bad, 443) }
    }
  }

  @Test fun routeSignatureIsBoundToConnectionGrantTargetAndRevision() {
    val seed = ByteArray(32) { 8 }
    val signer = Base64Url.encode(SoftwareEd25519.publicKeyFromSeed(seed))
    val target = PersonalTarget("workbench", targetId, signer, pin)
    val binding = PersonalBinding(endpoint, targetId, pin, 2)
    val row = """{"host":"100.64.0.7","kind":"systemVpn","port":443,"routeId":"$targetId"}"""
    val text = "cetus/personal/v1/routes\n" + """{"bindingId":"$targetId","connectionId":"$targetId","grantRev":2,"kind":"workbench","pin":"$pin","routeRev":7,"routes":[$row],"signKey":"$signer","targetId":"$targetId"}"""
    val proof = Base64Url.encode(SoftwareEd25519.sign(seed, text.toByteArray()))
    val selected = verifiedVpn(target, binding, text, proof, targetId, targetId, 6)
    assertEquals(7L, selected.revision)
    assertEquals("100.64.0.7", selected.endpoint.host)
    assertThrows(Exception::class.java) { verifiedVpn(target, binding, text, proof, targetId, targetId, 8) }
    assertThrows(Exception::class.java) { verifiedVpn(target, binding, text, proof, targetId, "other", 6) }
    assertThrows(Exception::class.java) { verifiedVpn(target, binding, text, proof, "other", targetId, 6) }
    assertThrows(Exception::class.java) { verifiedVpn(target, binding.copy(grantRev = 3), text, proof, targetId, targetId, 6) }
    assertThrows(Exception::class.java) { verifiedVpn(target.copy(pin = key), binding, text, proof, targetId, targetId, 6) }
    assertThrows(Exception::class.java) { verifiedVpn(target, binding, text.replace("0.7", "0.9"), proof, targetId, targetId, 6) }
  }

  @Test fun clientPinsOneRouteWithoutProxiesRedirectsRetriesOrDns() {
    val peer = PersonalEndpoint.parse(endpoint)
    val client = personalClient(peer, pin, SocketFactory.getDefault(), PinnedTrustManager(pin))
    assertEquals(Proxy.NO_PROXY, client.proxy)
    assertFalse(client.followRedirects || client.followSslRedirects || client.retryOnConnectionFailure)
    assertEquals("192.168.1.2", client.dns.lookup("192.168.1.2").single().hostAddress)
    assertThrows(Exception::class.java) { client.dns.lookup("192.168.1.3") }
  }

  @Test fun pinMismatchNeverOpensAndOldRouteCannotReuseSocketId() {
    val spki = byteArrayOf(1, 2, 3)
    val manager = PinnedTrustManager(Base64Url.sha256Base64Url(spki))
    assertThrows(TlsPinMismatchException::class.java) { manager.checkPeerSpki(byteArrayOf(4)) }
    assertNull(manager.verifiedPeerSpkiB64)
    manager.checkPeerSpki(spki)
    assertEquals(Base64Url.sha256Base64Url(spki), manager.verifiedPeerSpkiB64)
    val first = PersonalTicket()
    val second = PersonalTicket()
    first.bind(first.routeId, first.generation, 1)
    assertThrows(Exception::class.java) { first.bind(first.routeId, first.generation, 1) }
    assertThrows(Exception::class.java) { second.bind(first.routeId, second.generation, 1) }
    assertThrows(Exception::class.java) { second.bind(second.routeId, first.generation, 1) }
    second.bind(second.routeId, second.generation, 1)
    assertFalse(second.matches(1, first.generation))
    assertFalse(second.matches(2, second.generation))
    assertTrue(second.matches(1, second.generation))
  }

  @Test fun noBusinessBeforeConfirmationAndNeverOnPairSocket() {
    val frames = PersonalFrames("connect")
    assertThrows(Exception::class.java) { frames.confirm(1024) }
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"req\"}", true) }
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"pair/open\"}", true) }
    frames.checkText(open(), true)
    frames.checkText("{\"t\":\"connect/challenge\",\"proof\":\"target\"}", false)
    frames.checkText("{\"t\":\"connect/prove\"}", true)
    frames.checkText("{\"t\":\"connect/accepted\",\"connectionId\":\"c\"}", false)
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"req\"}", true) }
    frames.confirm(1024)
    assertEquals("c", frames.verifiedConnection())
    frames.checkText("{\"t\":\"req\"}", true)
    frames.checkText("{\"t\":\"res\"}", false)
    frames.checkText("{\"t\":\"approval/request\"}", false)
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"bot/turn/terminal\"}", false) }
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"req\"}", false) }
    assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"req\",\"x\":\"${"文".repeat(400)}\"}", true) }
    val pair = PersonalFrames("pair")
    pair.checkText("{\"t\":\"pair/open\"}", true)
    pair.checkText("{\"t\":\"pair/challenge\",\"proof\":\"target\"}", false)
    pair.checkText("{\"t\":\"pair/confirm\"}", true)
    pair.checkText("{\"t\":\"pair/accepted\"}", false)
    assertThrows(Exception::class.java) { pair.confirm(1024) }
    assertThrows(Exception::class.java) { pair.checkText("{\"t\":\"req\"}", true) }
  }

  @Test fun botCannotReceiveWorkbenchEvents() {
    val frames = PersonalFrames("connect", "bot")
    frames.checkText(open("bot"), true)
    frames.checkText("{\"t\":\"connect/challenge\",\"proof\":\"target\"}", false)
    frames.checkText("{\"t\":\"connect/prove\"}", true)
    frames.checkText("{\"t\":\"connect/accepted\",\"connectionId\":\"c\"}", false)
    frames.confirm(1024)
    for (type in listOf("res", "bot/turn/delta", "bot/turn/terminal")) frames.checkText("{\"t\":\"$type\"}", false)
    for (type in listOf("req", "bot/turn/started", "event", "assistant", "approval/request", "question/request", "interaction/closed")) {
      assertThrows(Exception::class.java) { frames.checkText("{\"t\":\"$type\"}", false) }
    }
  }

  @Test fun revocationRequiresTheExactRejectionAfterThisSocketsOwnOpening() {
    val proof = Base64Url.encode(ByteArray(64))
    val rejection = """{"t":"connect/rejected","code":"auth/binding-revoked","revokedProof":"$proof"}"""
    assertThrows(Exception::class.java) { PersonalFrames("connect").checkText(rejection, false) }
    assertThrows(Exception::class.java) { PersonalFrames("pair").checkText(rejection, false) }
    assertThrows(Exception::class.java) { PersonalFrames("connect").checkText(open("bot"), true) }
    assertThrows(Exception::class.java) { PersonalFrames("connect").checkText(open(nonce = "bad"), true) }
    for (bad in listOf(rejection.replace("auth/binding-revoked", "auth/invalid"), rejection.replace(proof, "short"),
      rejection.replaceFirst("{", "{\"extra\":1,"), rejection.replaceFirst("{", "{\"code\":\"other\","), rejection + "{}")) {
      val frames = PersonalFrames("connect")
      frames.checkText(open(), true)
      assertThrows(Exception::class.java) { frames.checkText(bad, false) }
    }
    val unsigned = PersonalFrames("connect")
    unsigned.checkText(open(), true)
    assertNull(unsigned.checkText("""{"t":"connect/rejected","code":"auth/binding-revoked"}""", false))
    val live = PersonalFrames("connect")
    live.checkText(open(), true)
    live.checkText("""{"t":"connect/challenge","proof":"p"}""", false)
    live.checkText("""{"t":"connect/prove"}""", true)
    live.checkText("""{"t":"connect/accepted","connectionId":"c"}""", false)
    live.confirm(1024)
    val unverified = assertThrows(PersonalTransportFailure::class.java) {
      live.checkText("""{"t":"connect/rejected","code":"auth/binding-revoked"}""", false)
    }
    assertEquals("auth/invalid", unverified.code)
    val signed = PersonalFrames("connect")
    signed.checkText(open(), true)
    assertEquals(key, signed.checkText(rejection, false)?.opening?.phoneNonce)
    assertThrows(Exception::class.java) { signed.checkText(rejection, false) }
  }

  @Test fun grantChangeIsolatesOldJournalsAndOnlyRevocationErasesThem() {
    val old = PersonalBinding(endpoint, targetId, pin, 1)
    val next = old.copy(grantRev = 2, scopeHash = key)
    val journal = """{"schema":1,"rows":[{"grantRev":1,"status":"unknown"}]}"""
    val data = JSONObject().put("operations", journal).put("bot-operations", journal).put("offline", "text")
      .put("vpn", JSONObject()).put("deviceKey", key).put("binding", "retain").put("kind", "workbench")
      .put("targetId", targetId).put("signKey", key).put("pin", pin)
    val scope = Base64Url.sha256Base64Url("""["workbench","$targetId","$targetId","$key","$targetId",1,"$pin","$key","$pin"]""".toByteArray())
    val cache = """{"scope":"$scope","ownerRef":"$targetId"}"""
    data.checkPersonalWrite("offline", cache, old)
    data.checkPersonalWrite("operations", journal, old)
    data.isolatePreviousGrant(old, old)
    assertEquals(journal, data.getString("operations"))
    data.isolatePreviousGrant(old, next)
    assertThrows(Exception::class.java) { data.checkPersonalWrite("offline", cache, next) }
    data.checkPersonalWrite("operations", journal.replace("\"grantRev\":1", "\"grantRev\":2"), next)
    for (name in listOf("offline", "operations", "bot-operations", "vpn")) assertFalse(data.has(name))
    for (name in listOf("operations", "bot-operations")) {
      assertEquals(journal, data.getJSONObject("previousGrants").getJSONObject("1").getString(name))
      assertThrows(Exception::class.java) { data.checkPersonalWrite(name, journal, next) }
    }
    data.put("operations", "new").put("bot-operations", "new").put("offline", "private").put("vpn", JSONObject())
    data.eraseRevokedAccess()
    for (name in listOf("offline", "operations", "bot-operations", "vpn", "previousGrants")) assertFalse(data.has(name))
    assertEquals(key, data.getString("deviceKey"))
    assertEquals("retain", data.getString("binding"))
    assertThrows(PersonalTransportFailure::class.java) { data.requireActiveBinding() }
    for (name in listOf("offline", "operations", "bot-operations")) {
      assertThrows(PersonalTransportFailure::class.java) { data.checkPersonalWrite(name, journal, next) }
    }
    data.checkPersonalWrite("unbind", "pending", next)
    data.put("unbind", "pending").eraseRevokedAccess()
    assertEquals("pending", data.getString("unbind"))
    assertThrows(Exception::class.java) { data.checkPersonalWrite("unbind", "replace", next) }
  }

  @Test fun pendingIsReadOnlyEvidenceAndRevisionsCannotRollBackOrChangeSubject() {
    val target = PersonalTarget("workbench", targetId, key, pin)
    val binding = JSONObject().put("keyRef", ref).put("targetId", targetId).put("kind", "workbench").put("signKey", key)
      .put("pin", pin).put("deviceKey", key).put("name", "test").put("endpoint", endpoint).put("scopeHash", pin)
      .put("bindingId", targetId).put("grantRev", JSONObject.NULL)
    val pending = target.binding(binding.toString(), ref, key)
    assertNull(pending.grantRev)
    val active = target.binding(binding.put("grantRev", 2).toString(), ref, key)
    active.validateUpdate(pending)
    assertThrows(Exception::class.java) { pending.validateUpdate(active) }
    assertThrows(Exception::class.java) { active.copy(grantRev = 1).validateUpdate(active) }
    assertThrows(Exception::class.java) { active.copy(scopeHash = key).validateUpdate(active) }
    assertThrows(Exception::class.java) { target.binding(binding.toString(), ref, pin) }
    assertThrows(Exception::class.java) { target.binding(binding.put("pin", key).toString(), ref, key) }
    assertThrows(Exception::class.java) { target.binding(binding.put("pin", pin).put("secret", pin).toString(), ref, key) }
  }

  @Test fun onlyPersonalDeviceProofsForThisVerifiedTargetAreSignable() {
    val seed = ByteArray(32) { 7 }
    val signer = Base64Url.encode(SoftwareEd25519.publicKeyFromSeed(seed))
    val target = PersonalTarget("workbench", targetId, signer, pin)
    val binding = PersonalBinding(endpoint, targetId, pin, null)
    val transcript = """{"bindingId":"$targetId","deviceKey":"$key","flow":"pair","kind":"workbench","path":"/personal/pair/v1","pin":"$pin","scopeHash":"$pin","signKey":"$signer","targetId":"$targetId","v":1}"""
    val signed = "cetus/personal/v1/pair/target\n{\"transcript\":$transcript}"
    val proof = Base64Url.encode(SoftwareEd25519.sign(seed, signed.toByteArray()))
    val text = "cetus/personal/v1/pair/device\n{\"decision\":\"allow\",\"targetProof\":\"$proof\",\"transcript\":$transcript}"
    target.checkProof(text, key, binding, "pair")
    for (bad in listOf(text.replace("/device", "/target"), text.replace("/device", "/accepted"), text.replace("pair", "connect"),
      text.replace(pin, key), text.replace("workbench", "bot"), text.replace(proof, "A".repeat(86)), "platform/offer\n{}")) {
      assertThrows(Exception::class.java) { target.checkProof(bad, key, binding, "pair") }
    }
  }
}
