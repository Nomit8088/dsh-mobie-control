package dev.dshmobile.nativemod

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File

class InstallInspectionTest {
  private val bytes = ByteArray(32) { it.toByte() }
  private val device = DeviceIdentity("d_" + Base64Url.sha256HexLower(bytes).take(32), Base64Url.encode(bytes), "software-ed25519-keystore-wrapped")
  private val login = "dsh-mobile.platform.login.v1." + Base64Url.encode("device\u0000${device.deviceId}".toByteArray())
  private val retirement = "retirement-fixture"

  private fun inspect(identity: DeviceIdentity?, records: Map<String, String>, traces: Boolean = false) =
    InstallInspection.snapshot(retirement, { identity }, { filter -> records.filterKeys(filter) }, { traces })

  @Test fun onlyEmptyInstallIsFresh() {
    assertEquals("absent", inspect(null, emptyMap())["state"])
    val index = mapOf("cetus.access.v1" to "index")
    assertEquals(index, inspect(null, index)["records"])
    assertEquals("ambiguous", inspect(null, emptyMap(), true)["state"])
    assertEquals("ambiguous", inspect(null, mapOf(login to "login"))["state"])
    assertEquals("ambiguous", inspect(device, mapOf("dsh-mobile.platform.trust.v2" to "unknown"))["state"])
    assertEquals("ambiguous", inspect(device, mapOf(login + "other" to "foreign"))["state"])
  }

  @Test fun snapshotOnlyReturnsBootstrapRecordsAndNeverTreatsStorageFailureAsAbsent() {
    val selected = mapOf(login to "session", "dsh-mobile.platform.trust.v1" to "trust", "cetus.access.v1" to "index")
    val result = inspect(device, selected + ("arbitrary.settings" to "omit"))
    assertEquals("managed", result["state"])
    assertEquals(selected, result["records"])
    assertEquals("retiring", inspect(device, selected + (retirement to "pending"))["state"])
    assertEquals(mapOf("state" to "unavailable"), InstallInspection.snapshot(retirement, { device }, { error("unreadable") }, { false }))
    assertEquals(mapOf("state" to "unavailable"), InstallInspection.snapshot(retirement, { error("locked") }, { emptyMap() }, { false }))
  }

  @Test fun identityNeedsMatchingKeyMaterialAndSupportedMetadata() {
    val metadata = mapOf("deviceId" to device.deviceId, "publicKeyB64url" to device.publicKeyB64url,
      "storageMode" to device.storageMode, "sealedSeed" to "v1:wrapped", "createdAt" to 1L)
    fun read(values: Map<String, *>, publicKey: ByteArray? = bytes) =
      inspectDeviceMetadata(values, hasSigningKey = false, hasWrapKey = true) { publicKey }
    assertEquals(device, read(metadata))
    for (bad in listOf(metadata - "deviceId", metadata - "sealedSeed", metadata + ("storageMode" to "future"),
        metadata + ("deviceId" to "corrupt"), metadata + ("schema" to 2), emptyMap())) {
      assertThrows(IdentityStorageException::class.java) { read(bad) }
    }
    assertThrows(IdentityStorageException::class.java) { read(metadata, null) }
    assertThrows(IdentityStorageException::class.java) { read(metadata, ByteArray(32)) }
    assertNull(inspectDeviceMetadata(emptyMap<String, String>(), false, false) { error("must not request a key") })
  }

  @Test fun interruptedStoreIsNeverRepairedByInspection() {
    val directory = java.nio.file.Files.createTempDirectory("install-probe").toFile()
    val base = File(directory, "store")
    val backup = File(directory, "store.bak")
    try {
      assertNull(readInspectionFile(base))
      assertTrue(directory.list()!!.isEmpty())
      base.writeText("base")
      assertEquals("base", readInspectionFile(base)!!.decodeToString())
      backup.writeText("old")
      assertThrows(IllegalStateException::class.java) { readInspectionFile(base) }
      assertEquals("base", base.readText())
      assertEquals("old", backup.readText())
    } finally {
      backup.delete()
      base.delete()
      directory.delete()
    }
  }

  @Test fun presetIsBoundedAndStrictUtf8() {
    val text = "{\"schema\":1,\"kind\":\"none\"}"
    assertEquals(text, readPresetText(text.byteInputStream()))
    for (bad in listOf(ByteArray(0), ByteArray(4097), byteArrayOf(0x80.toByte()), ("\uFEFF" + text).toByteArray())) {
      assertThrows(Exception::class.java) { readPresetText(ByteArrayInputStream(bad)) }
    }
  }

  @Test fun backgroundDeliveryRequiresTheSameActiveManagedSource() {
    val raw = """{"schema":1,"activeId":"managed","revision":1,"deviceId":"device","initialTrust":null,"profile":{"profileId":"managed","kind":"managed","displayName":"Cetus","createdAt":1,"sourceRef":{"origin":"https://example.org","issuer":"platform"}}}"""
    fun allows(index: String?) = allowsManagedPush(index, "device", "https://example.org", "platform")
    assertTrue(allows(null)) // Legacy install still needs the original authenticated login and scope.
    assertTrue(allows(raw))
    for (bad in listOf("", "{}", raw.replace("\"schema\":1", "\"schema\":2"), raw.replace("\"revision\":1", "\"revision\":0"),
      raw.replace("\"managed\"", "null"), raw.replace("device\"", "device2\""), raw.replace("example.org", "example.net"),
      raw.replace("null", "{}"), raw.replace("\"platform\"", "\"other\""), raw.replaceFirst("{", "{\"switch\":true,"))) {
      assertFalse(allows(bad))
    }
  }

  @Test fun legacyLoginKeepsNotificationsWithoutCreatingANewAccessIndex() {
    val scope = CetusPushScope("scope", device.deviceId, "account", "session", "registration", 1, 2000L,
      "platform", "https://example.org")
    val stored = """{"schemaVersion":2,"deviceId":"${device.deviceId}","deviceKeyFingerprint":"${Base64Url.sha256HexLower(bytes)}","accountId":"account","loginSessionId":"session","platformId":"platform","platformOrigin":"https://example.org","absoluteExpiresAt":2000}"""
    val records = mapOf(login to stored)
    assertTrue(matchesManagedLogin(records, device, scope, 1000L))
    assertFalse(matchesManagedLogin(records, device, scope, 2000L))
    assertFalse(matchesManagedLogin(records, device, scope.copy(loginSessionId = "foreign"), 1000L))
    assertFalse(matchesManagedLogin(records, device.copy(publicKeyB64url = Base64Url.encode(ByteArray(32))), scope, 1000L))
    assertFalse(matchesManagedLogin(records + ("cetus.access.v2" to "{}"), device, scope, 1000L))
    assertFalse(matchesManagedLogin(records + ("cetus.access.v1" to "{}"), device, scope, 1000L))
    assertEquals(mapOf(login to stored), records)
  }

  @Test fun coldPushChecksTheRetirementIndexAndLoginTogetherBeforeFirstBoot() {
    val index = "sha256:" + Base64Url.sha256HexLower(retirement.toByteArray())
    val records = mapOf(login to "login", InstallInspection.ACCESS to "index", ActiveAccess.KEY to "active")
    val ordinary = records + ("dsh-mobile.platform.trust.v1" to "unrelated")
    for (bad in listOf(null, "", "obsolete", index.dropLast(1), index.uppercase())) {
      assertNull(InstallInspection.pushRecords(bad) { error("must not open the store") })
    }
    assertEquals(records, InstallInspection.pushRecords(index) { filter -> ordinary.filterKeys(filter) })
    val pending = mapOf(retirement to "unreadable")
    for (input in listOf(ordinary + pending, pending + ordinary, mapOf(login to "legacy") + pending)) {
      var reads = 0
      assertNull(InstallInspection.pushRecords(index) { filter ->
        reads++
        input.filterKeys(filter).also { assertTrue(it.keys.all(records::containsKey)) }
      })
      assertEquals(1, reads)
    }
  }

  @Test fun coldPushNeverAdmitsCoercedLoginEvidence() {
    val scope = CetusPushScope("scope", device.deviceId, "account", "session", "registration", 1, 2000L,
      "platform", "https://example.org")
    val stored = """{"schemaVersion":2,"deviceId":"${device.deviceId}","deviceKeyFingerprint":"${Base64Url.sha256HexLower(bytes)}","accountId":"account","loginSessionId":"session","platformId":"platform","platformOrigin":"https://example.org","absoluteExpiresAt":2000}"""
    for (bad in listOf(stored.replace(":2,", ":\"2\","), stored.replace(":2000}", ":\"2000\"}"),
        stored.replace(":2000}", ":2000.1}"), stored.replace(":2,", ":2.1,"))) {
      assertFalse(matchesManagedLogin(mapOf(login to bad), device, scope, 1000L))
    }
  }

  @Test fun switchCannotSkipRetirementOrChangeTheChosenProfile() {
    val personal = "workbench:${"b".repeat(32)}"
    val managed = ActiveAccess("managed", 1, null)
    val intent = SwitchIntent("managed", personal, 1, "freezing")
    val freezing = ActiveAccess("managed", 1, intent)
    val retired = freezing.copy(intent = intent.copy(phase = "retired"))
    val activated = ActiveAccess(personal, 2, intent.copy(phase = "activated"))
    val complete = activated.copy(intent = null)
    assertTrue(managed.permitsManaged())
    assertFalse(freezing.permitsManaged())
    assertFalse(activated.permitsPersonal(personal, false))
    assertTrue(complete.permitsPersonal(personal, false))
    assertFalse(complete.permitsPersonal(personal, true))
    assertFalse(complete.permitsPersonal(personal.replace("workbench", "bot"), false))
    managed.requireNext(null, null)
    freezing.requireNext(managed, null)
    retired.requireNext(freezing, intent)
    activated.requireNext(retired, intent)
    complete.requireNext(activated, intent)
    assertThrows(Exception::class.java) { retired.requireNext(freezing, null) }
    assertThrows(Exception::class.java) { complete.requireNext(freezing, intent) }
    assertThrows(Exception::class.java) { activated.copy(activeId = null).requireNext(retired, intent) }
    assertThrows(Exception::class.java) { activated.copy(revision = 1).requireNext(retired, intent) }
    assertThrows(Exception::class.java) { freezing.requireNext(complete, null) }
  }

  @Test fun standaloneActiveRecordDoesNotImplyManagedAndFencesMalformedTransitions() {
    val raw = """{"schema":1,"activeId":null,"revision":0,"intent":null}"""
    val records = mapOf("cetus.active.v1" to raw)
    assertEquals("absent", inspect(null, records)["state"])
    assertEquals(records, inspect(null, records)["records"])
    val pointer = ActiveAccess.parse(raw)
    assertTrue(pointer.permitsPersonal("new", true))
    assertFalse(pointer.permitsManaged())
    assertFalse(pointer.permitsPersonal("new", false))
    for (bad in listOf(raw.replace("\"schema\":1", "\"schema\":2"), raw.replace("\"revision\":0", "\"revision\":-1"),
        raw.replaceFirst("null", "\"workbench:bad\""), raw.replace("\"intent\":null", "\"intent\":{}"))) {
      assertThrows(Exception::class.java) { ActiveAccess.parse(bad) }
    }
  }

  @Test fun aFailedStopCannotActivateAndRecoveryNeverUnfreezesOldCallers() {
    val store = object : ActiveStore {
      var raw: String? = null
      override fun activeRaw() = raw
      override fun compareAndSetActive(expected: String?, next: String, retired: SwitchIntent?) {
        check(raw == expected)
        ActiveAccess.parse(next).requireNext(expected?.let(ActiveAccess::parse), retired)
        raw = next
      }
    }
    val managed = """{"schema":1,"activeId":"managed","revision":1,"intent":null}"""
    val freezing = """{"schema":1,"activeId":"managed","revision":1,"intent":{"fromId":"managed","toId":null,"expectedRevision":1,"phase":"freezing"}}"""
    val retired = freezing.replace("freezing", "retired")
    val activated = retired.replace("retired", "activated").replaceFirst("\"managed\"", "null").replace("\"revision\":1", "\"revision\":2")
    val idle = """{"schema":1,"activeId":null,"revision":2,"intent":null}"""
    val old = AccessOwner { store }
    old.commit(null, managed)
    assertTrue(old.managed())
    assertFalse(old.canPair())
    old.commit(managed, freezing)
    assertFalse(old.live())
    assertThrows(Exception::class.java) { old.retire(freezing) { error("stop failed") } }
    assertThrows(Exception::class.java) { old.commit(freezing, retired) }
    assertEquals(freezing, store.raw)
    val resumed = AccessOwner { store }
    assertFalse(resumed.managed())
    resumed.retire(freezing) { assertEquals("managed", it) }
    resumed.commit(freezing, retired)
    resumed.commit(retired, activated)
    resumed.commit(activated, idle)
    assertFalse(resumed.live())
    assertFalse(old.live())
    val fresh = AccessOwner { store }
    assertTrue(fresh.canPair())
    assertFalse(fresh.managed())
    assertThrows(Exception::class.java) { old.commit(managed, freezing) }
  }
}
