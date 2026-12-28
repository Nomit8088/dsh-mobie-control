package dev.dshmobile.nativemod

import java.io.File
import java.io.InputStream
import org.json.JSONObject

internal data class IdentityNames(val preferences: String, val signing: String, val wrapping: String)

internal fun identityNames(personalRef: String?): IdentityNames {
  if (personalRef == null) return IdentityNames("dsh_mobile_device_identity", "dsh_mobile_device_ed25519_v1", "dsh_mobile_device_seed_wrap_v1")
  require(personalRef.matches(Regex("[0-9a-f]{32}")))
  val prefix = "cetus_personal_v1_$personalRef"
  return IdentityNames("${prefix}_identity", "${prefix}_ed25519", "${prefix}_wrap")
}

internal fun inspectDeviceMetadata(
  values: Map<String, *>, hasSigningKey: Boolean, hasWrapKey: Boolean,
  publicKey: (sealedSeed: String?) -> ByteArray?,
): DeviceIdentity? = with(DeviceIdentityStore) {
  fun invalid(): Nothing = throw IdentityStorageException("inconsistent device identity")
  if (values.isEmpty() && !hasSigningKey && !hasWrapKey) return null
  val mode = values[KEY_STORAGE_MODE] as? String ?: invalid()
  val sealed = when (mode) {
    MODE_ANDROID_KEYSTORE_ED25519 -> if (hasSigningKey && !hasWrapKey && KEY_SEALED_SEED !in values) null else invalid()
    MODE_SOFTWARE_KEYSTORE_WRAPPED -> if (hasWrapKey && !hasSigningKey) values[KEY_SEALED_SEED] as? String ?: invalid() else invalid()
    else -> invalid()
  }
  if (values.size != (if (sealed == null) 4 else 5) || values[KEY_CREATED_AT] !is Long) invalid()
  val key = publicKey(sealed) ?: invalid()
  if (key.size != ED25519_PUBLIC_KEY_BYTES || values[KEY_PUBLIC_KEY] != Base64Url.encode(key)) invalid()
  val id = DEVICE_ID_PREFIX + Base64Url.sha256HexLower(key).take(DEVICE_ID_HEX_CHARS)
  if (id != values[KEY_DEVICE_ID]) invalid()
  return DeviceIdentity(id, Base64Url.encode(key), mode)
}

// AtomicFile.openRead() may rename a backup or discard a pending write. Leave both for recovery.
internal fun readInspectionFile(base: File): ByteArray? {
  check(!File(base.path + ".bak").exists() && !File(base.path + ".new").exists())
  return if (base.exists()) base.readBytes() else null
}

internal fun readPresetText(input: InputStream): String {
  val buffer = ByteArray(4097)
  var offset = 0
  while (offset < buffer.size) {
    val count = input.read(buffer, offset, buffer.size - offset)
    if (count == -1) break
    check(count > 0)
    offset += count
  }
  require(offset in 1..4096)
  return buffer.decodeToString(0, offset, throwOnInvalidSequence = true).also { require(!it.startsWith('\uFEFF')) }
}

/** Decrypted bootstrap records stop at the trusted TS parser. They are neither UI state nor diagnostics. */
internal object InstallInspection {
  const val ACCESS = "cetus.access.v1"
  const val RETIREMENT_INDEX = "dev.dshmobile.nativemod.RETIREMENT_INDEX"
  private val metadata = Regex("sha256:[0-9a-f]{64}")
  private const val LOGIN = "dsh-mobile.platform.login.v1."
  private val keys = setOf(ACCESS, ActiveAccess.KEY, "dsh-mobile.platform.scope.v1", "dsh-mobile.platform.trust.v1", "dsh-mobile.platform.time.v1")
  private val families = keys.map { it.substringBeforeLast('.') + "." } + "dsh-mobile.platform.login."

  fun loginKey(deviceId: String) = LOGIN + Base64Url.encode("device\u0000$deviceId".toByteArray())

  // A cold FCM service has no JS runtime. Check for a retirement intent in the same encrypted
  // map snapshot as the login. Its presence alone is sufficient, even if its value is unreadable.
  fun pushRecords(index: String?, read: ((String) -> Boolean) -> Map<String, String>): Map<String, String>? {
    if (index == null || !metadata.matches(index)) return null
    val digest = index.removePrefix("sha256:")
    var retiring = false
    val selected = read { key ->
      if (Base64Url.sha256HexLower(key.toByteArray(Charsets.UTF_8)) == digest) retiring = true
      !retiring && (key.startsWith("dsh-mobile.platform.login.") || key.startsWith("cetus.access.") || key.startsWith("cetus.active."))
    }
    return selected.takeUnless { retiring }
  }

  fun snapshot(
    retirementKey: String, identity: () -> DeviceIdentity?,
    read: ((String) -> Boolean) -> Map<String, String>, managedTraces: () -> Boolean,
  ): Map<String, Any> = try {
    require(retirementKey.isNotBlank() && retirementKey.length <= 200)
    val device = identity()
    val traces = managedTraces()
    val records = read { key ->
      key == retirementKey || families.any(key::startsWith) || (device == null && key.startsWith("dsh-mobile.platform."))
    }
    val login = device?.let { loginKey(it.deviceId) }
    when {
      records.keys.any { it !in keys && it != login && it != retirementKey } ||
        (device == null && (traces || records.keys.any { it != ACCESS && it != ActiveAccess.KEY })) -> mapOf("state" to "ambiguous")
      device == null -> mapOf("state" to "absent", "records" to records)
      else -> mapOf("state" to if (retirementKey in records) "retiring" else "managed",
        "identity" to device.toNativeMap(), "records" to records)
    }
  } catch (_: Exception) {
    mapOf("state" to "unavailable")
  }
}

internal fun DeviceIdentity.toNativeMap() = mapOf(
  "deviceId" to deviceId, "publicKeyB64url" to publicKeyB64url, "storageMode" to storageMode,
)

internal fun matchesManagedLogin(records: Map<String, String>, device: DeviceIdentity, scope: CetusPushScope, now: Long): Boolean {
  if (now >= scope.absoluteExpiresAt || device.deviceId != scope.deviceId) return false
  val key = InstallInspection.loginKey(device.deviceId)
  if (records[ActiveAccess.KEY]?.let { !ActiveAccess.parse(it).permitsManaged() } == true) return false
  if (records.keys.any { it != key && it != InstallInspection.ACCESS && it != ActiveAccess.KEY } ||
    !allowsManagedPush(records[InstallInspection.ACCESS], scope.deviceId, scope.platformOrigin, scope.platformId)) return false
  val persisted = records[key]?.let(::JSONObject) ?: return false
  val expiry = persisted.opt("absoluteExpiresAt")
  return persisted.opt("schemaVersion") == 2 && persisted.opt("deviceId") == scope.deviceId &&
    persisted.opt("deviceKeyFingerprint") == Base64Url.sha256HexLower(Base64Url.decode(device.publicKeyB64url)) &&
    persisted.opt("accountId") == scope.accountId && persisted.opt("loginSessionId") == scope.loginSessionId &&
    persisted.opt("platformId") == scope.platformId && persisted.opt("platformOrigin") == scope.platformOrigin &&
    (expiry is Int || expiry is Long) && (expiry as Number).toLong() == scope.absoluteExpiresAt
}

/** A missing index keeps legacy admission. Any present index must confirm the active source. */
internal fun allowsManagedPush(raw: String?, deviceId: String, origin: String, issuer: String): Boolean {
  if (raw == null) return true
  fun integer(value: Any) = (value is Int || value is Long) && (value as Number).toLong() in 0..9_007_199_254_740_991L
  return runCatching {
    val index = JSONObject(raw)
    val profile = index.getJSONObject("profile")
    val source = profile.getJSONObject("sourceRef")
    index.length() == 6 && index.get("schema") == 1 && index.get("activeId") == "managed" &&
      index.get("deviceId") == deviceId && index.get("initialTrust") === JSONObject.NULL &&
      integer(index.get("revision")) && index.getLong("revision") > 0 && profile.length() == 5 &&
      profile.get("profileId") == "managed" && profile.get("kind") == "managed" && integer(profile.get("createdAt")) &&
      (profile.get("displayName") as String).let { it.isNotBlank() && it.length <= 64 } && source.length() == 2 &&
      source.get("origin") == origin && source.get("issuer") == issuer
  }.getOrDefault(false)
}
