package dev.dshmobile.nativemod

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Read the same fixture as the protocol tests, whether launched from the repository or Gradle module. */
class PersonalVectorsTest {
  private val vector = generateSequence(File("").absoluteFile) { it.parentFile }
    .map { File(it, "packages/mobile-protocol/test/personal-vectors.json") }
    .first { it.isFile }.let { JSONObject(it.readText(Charsets.UTF_8)) }
  private val proofs = vector.getJSONArray("proofs")
  private val targetKey = vector.getString("signKey")
  private val deviceKey = vector.getString("deviceKey")
  private val targetSeed = ByteArray(32) { 7 }
  private val deviceSeed = ByteArray(32) { 8 }
  private val domains = listOf("pair/target", "pair/device", "pair/accepted", "connect/target", "connect/device", "connect/accepted")

  @Test fun androidReproducesEveryUtf8SignatureAndTheSixDigitCode() {
    assertEquals(targetKey, Base64Url.encode(SoftwareEd25519.publicKeyFromSeed(targetSeed)))
    assertEquals(deviceKey, Base64Url.encode(SoftwareEd25519.publicKeyFromSeed(deviceSeed)))
    assertEquals(domains.size, proofs.length())
    domains.forEachIndexed { i, domain ->
      val row = proofs.getJSONObject(i)
      val text = row.getString("text")
      val signature = row.getString("proof")
      val device = domain.endsWith("/device")
      val signer = if (device) deviceKey else targetKey
      assertEquals("cetus/personal/v1/$domain", text.substringBefore('\n'))
      val bytes = text.toByteArray(Charsets.UTF_8)
      assertEquals(domain, signature, Base64Url.encode(SoftwareEd25519.sign(if (device) deviceSeed else targetSeed, bytes)))
      assertTrue(domain, SoftwareEd25519.verify(signer, text, signature))
      assertFalse(domain, SoftwareEd25519.verify(if (device) targetKey else deviceKey, text, signature))
      assertFalse(domain, SoftwareEd25519.verify(signer, text.replaceFirst("\n", "\r\n"), signature))
      val body = JSONObject(text.substringAfter('\n'))
      if (device) assertEquals(proofs.getJSONObject(i - 1).getString("proof"), body.getString("targetProof"))
      if (domain.endsWith("/accepted")) {
        assertEquals(proofs.getJSONObject(i - 2).getString("proof"), body.getString("targetProof"))
        assertEquals(proofs.getJSONObject(i - 1).getString("proof"), body.getString("deviceProof"))
        val rev = body.getJSONObject("result").getLong("grantRev")
        val altered = text.replaceFirst("\"grantRev\":$rev", "\"grantRev\":${rev + 1}")
        assertEquals(rev + 1, JSONObject(altered.substringAfter('\n')).getJSONObject("result").getLong("grantRev"))
        assertFalse(domain, SoftwareEd25519.verify(targetKey, altered, signature))
      }
    }
    val hash = Base64Url.sha256HexLower(proofs.getJSONObject(0).getString("text").toByteArray(Charsets.UTF_8))
    assertEquals(vector.getString("shortCode"), (hash.take(8).toLong(16) % 1_000_000).toString().padStart(6, '0'))
  }

  @Test fun onlyDeviceContextsForTheCurrentFlowCanReachTheNativeSigningKey() {
    val target = PersonalTarget("workbench", vector.getString("targetId"), targetKey, vector.getString("pin"))
    val pending = PersonalBinding("wss://192.168.1.25:3782/personal/pair/v1", vector.getString("bindingId"), vector.getString("scopeHash"), null)
    for ((flow, binding) in listOf("pair" to pending, "connect" to pending.copy(grantRev = 1))) {
      domains.forEachIndexed { i, domain ->
        val text = proofs.getJSONObject(i).getString("text")
        if (domain == "$flow/device") {
          target.checkProof(text, deviceKey, binding, flow)
          assertThrows(Exception::class.java) { target.checkProof(text, targetKey, binding, flow) }
          val substituted = text.replace(proofs.getJSONObject(i - 1).getString("proof"), proofs.getJSONObject(i + 1).getString("proof"))
          assertThrows(Exception::class.java) { target.checkProof(substituted, deviceKey, binding, flow) }
        } else {
          assertThrows(Exception::class.java) { target.checkProof(text, deviceKey, binding, flow) }
        }
      }
    }
  }

  @Test fun signedRevocationWorksAtReconnectAndDuringAnyStageWithoutAcceptingAReplay() {
    val vectorProof = vector.getJSONObject("revocation")
    val proof = vectorProof.getString("proof")
    val target = PersonalTarget("workbench", vector.getString("targetId"), targetKey, vector.getString("pin"))
    val binding = PersonalBinding("wss://192.168.1.25:3782/personal/pair/v1", vector.getString("bindingId"), vector.getString("scopeHash"), 1)
    val nonce = JSONObject(proofs.getJSONObject(3).getString("text").substringAfter('\n')).getJSONObject("transcript").getString("phoneNonce")
    val open = """{"t":"connect/open","v":1,"kind":"workbench","targetId":"${target.targetId}","bindingId":"${binding.id}","phoneNonce":"$nonce","caps":["session/list/page"]}"""
    val rejected = """{"t":"connect/rejected","code":"auth/binding-revoked","revokedProof":"$proof"}"""
    for (stage in 0..4) {
      val frames = PersonalFrames("connect")
      frames.checkText(open, true)
      if (stage >= 1) frames.checkText("""{"t":"connect/challenge","proof":"p"}""", false)
      if (stage >= 2) frames.checkText("""{"t":"connect/prove"}""", true)
      if (stage >= 3) frames.checkText("""{"t":"connect/accepted","connectionId":"c"}""", false)
      if (stage >= 4) frames.confirm(1024)
      val evidence = checkNotNull(frames.checkText(rejected, false))
      assertEquals(vectorProof.getString("text"), evidence.opening.revocationText(target, binding))
      evidence.check(target, binding, target.pin)
      assertThrows(Exception::class.java) { evidence.check(target, binding, deviceKey) }
      assertThrows(Exception::class.java) { evidence.check(target.copy(pin = deviceKey), binding, deviceKey) }
      assertThrows(Exception::class.java) { evidence.check(target.copy(signKey = deviceKey), binding, target.pin) }
      assertThrows(Exception::class.java) { evidence.check(target.copy(kind = "bot"), binding, target.pin) }
      assertThrows(Exception::class.java) { evidence.check(target.copy(targetId = binding.id), binding, target.pin) }
      assertThrows(Exception::class.java) { evidence.check(target, binding.copy(id = target.targetId), target.pin) }
      assertThrows(Exception::class.java) { frames.checkText("""{"t":"req"}""", true) }
    }
    val next = PersonalFrames("connect")
    next.checkText(open.replace(nonce, deviceKey), true)
    val replay = checkNotNull(next.checkText(rejected, false))
    assertEquals("auth/invalid", assertThrows(PersonalTransportFailure::class.java) {
      replay.check(target, binding, target.pin)
    }.code)
  }
}
