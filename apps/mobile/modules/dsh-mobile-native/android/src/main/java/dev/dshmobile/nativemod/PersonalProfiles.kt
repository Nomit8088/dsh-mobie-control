package dev.dshmobile.nativemod

import android.content.Context
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import org.json.JSONObject

private val profileFile = Regex("cetus_personal_v1_([0-9a-f]{32})_identity_data\\.json(?:\\.bak|\\.new)?")

/** A filename is a candidate for reinspection only. An unreadable entry must never look like an empty directory. */
internal fun personalBindingRefs(files: Array<String>?, hasBinding: (String) -> Boolean): List<String> =
  checkNotNull(files).mapNotNull { profileFile.matchEntire(it)?.groupValues?.get(1) }.distinct().filter { ref ->
    try { hasBinding(ref) } catch (_: Exception) { true }
  }.sorted()

internal fun JSONObject.checkPersonalIdentity(ref: String, device: DeviceIdentity?): DeviceIdentity {
  checkNotNull(device)
  check(get("schema") == 1 && get("keyRef") == ref && get("deviceKey") == device.publicKeyB64url)
  return device
}

internal fun validatePersonalItem(name: String, value: String?) {
  val bytes = when (name) {
    "operations", "bot-operations", "offline" -> 1_048_576
    "unbind" -> 4096
    else -> throw IllegalArgumentException("unknown personal item")
  }
  require(value == null || value.toByteArray().size <= bytes)
}

internal fun JSONObject.requireActiveBinding() {
  if (has("revoked")) throw PersonalTransportFailure("auth/binding-revoked")
  check(!has("unbind"))
}

internal fun JSONObject.personalIdentitySummary(device: DeviceIdentity, ref: String): Map<String, Any> {
  // Only eraseRevokedAccess writes this marker. Do not coerce strings or infer it from an unbind request.
  val revoked = has("revoked")
  check(!revoked || get("revoked") == true)
  return device.toNativeMap() + mapOf("keyRef" to ref, "revoked" to revoked)
}

internal fun JSONObject.eraseRevokedAccess() {
  for (key in listOf("offline", "operations", "bot-operations", "vpn", "previousGrants")) remove(key)
  put("revoked", true)
}

internal fun JSONObject.isolatePreviousGrant(previous: PersonalBinding?, next: PersonalBinding) {
  val revision = previous?.grantRev ?: return
  if (revision == next.grantRev) return
  remove("offline")
  remove("vpn")
  // The next authorization cannot read, merge, retry or overwrite unresolved operations from this one.
  val journals = JSONObject()
  for (key in listOf("operations", "bot-operations")) if (has(key)) journals.put(key, remove(key))
  if (journals.length() > 0) {
    val archive = if (has("previousGrants")) getJSONObject("previousGrants") else JSONObject()
    check(!archive.has(revision.toString()))
    put("previousGrants", archive.put(revision.toString(), journals))
  }
}

internal fun JSONObject.checkPersonalWrite(key: String, value: String?, binding: PersonalBinding) {
  if (key == "unbind") {
    check(!has("unbind") && value != null)
    return
  }
  requireActiveBinding()
  val revision = checkNotNull(binding.grantRev)
  if (key == "offline") {
    if (value == null) return
    val cache = JSONObject(value)
    val target = PersonalTarget(getString("kind"), getString("targetId"), getString("signKey"), getString("pin"))
    check(cache.get("scope") == target.offlineScope(binding, getString("deviceKey"), cache.get("ownerRef") as String))
  } else {
    val rows = JSONObject(checkNotNull(value)).getJSONArray("rows")
    check(rows.length() > 0)
    for (i in 0 until rows.length()) check(rows.getJSONObject(i).getLong("grantRev") == revision)
  }
}

/** Each target has its own signing identity and one separately encrypted, no-backup envelope. */
internal class PersonalProfiles(private val context: Context) {
  private val root = context.noBackupFilesDir
  private class Profile(val ref: String, val target: PersonalTarget, val identity: DeviceIdentity, val data: JSONObject) {
    val binding = if (data.has("binding")) target.binding(data.getString("binding"), ref, identity.publicKeyB64url) else null
    fun summary() = identity.toNativeMap() + ("keyRef" to ref)
  }

  private fun alias(ref: String) = identityNames(ref).preferences + "_data"
  private fun store(ref: String) = PlatformSecureStore(context, "${alias(ref)}.json", alias(ref))
  private fun identity(ref: String) = DeviceIdentityStore(context, ref)

  private fun read(ref: String): Profile {
    val raw = checkNotNull(store(ref).inspect { it == RECORD }[RECORD])
    val data = JSONObject(raw)
    val device = data.checkPersonalIdentity(ref, identity(ref).getIdentity())
    if (ref in pendingRevocations) persistRevocation(ref, data)
    val target = PersonalTarget(data.getString("kind"), data.getString("targetId"), data.getString("signKey"), data.getString("pin"))
    return Profile(ref, target, device, data)
  }

  private fun write(ref: String, data: JSONObject) {
    val raw = data.toString()
    val storage = store(ref)
    storage.set(RECORD, raw)
    check(storage.inspect { it == RECORD }[RECORD] == raw)
  }

  fun revoke(ref: String, receipt: PersonalRevocation, verifiedPin: String) = synchronized(lock) {
    val profile = read(ref)
    receipt.check(profile.target, checkNotNull(profile.binding), verifiedPin)
    try { persistRevocation(ref, profile.data) }
    catch (_: Exception) { throw PersonalTransportFailure("ERR_PERSONAL_ACCESS") }
  }

  private fun persistRevocation(ref: String, data: JSONObject) {
    // Keep a failed write fenced in this process; every subsequent access must finish the same purge first.
    pendingRevocations.add(ref)
    data.eraseRevokedAccess()
    write(ref, data)
    pendingRevocations.remove(ref)
  }

  fun create(target: PersonalTarget) = synchronized(lock) {
    val ref = Base64Url.sha256HexLower(ByteArray(32).also { SecureRandom().nextBytes(it) }).take(32)
    check(!File(root, "${alias(ref)}.json").exists())
    val store = identity(ref)
    check(store.getIdentity() == null)
    val device = store.ensureIdentity()
    val data = JSONObject().put("schema", 1).put("keyRef", ref).put("kind", target.kind).put("targetId", target.targetId)
      .put("signKey", target.signKey).put("pin", target.pin).put("deviceKey", device.publicKeyB64url)
    write(ref, data)
    read(ref).summary()
  }

  fun get(ref: String) = synchronized(lock) {
    val profile = read(ref)
    profile.data.personalIdentitySummary(profile.identity, ref)
  }

  fun list() = synchronized(lock) {
    // Never retry a pending revocation write while enumerating the directory.
    personalBindingRefs(root.list()) { ref -> ref in pendingRevocations || read(ref).binding != null }
  }

  fun binding(ref: String): String? = synchronized(lock) {
    val profile = read(ref)
    profile.binding?.let { profile.data.getString("binding") }
  }

  fun save(ref: String, raw: String, pairedEndpoint: String?) = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    val next = profile.target.binding(raw, ref, profile.identity.publicKeyB64url)
    next.validateUpdate(profile.binding)
    if (profile.binding == null) check(next.endpoint == pairedEndpoint)
    profile.data.isolatePreviousGrant(profile.binding, next)
    // Store only parsed fields, never trailing data or an invitation supplied as an extra field.
    write(ref, profile.data.put("binding", JSONObject(raw).toString()))
  }

  fun route(ref: String, inviteEndpoint: String?): PersonalRoute = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    val pairing = inviteEndpoint != null
    check(pairing == (profile.binding == null))
    val endpoint = PersonalEndpoint.parse(inviteEndpoint ?: checkNotNull(profile.binding).endpoint)
    PersonalRoute(ref, endpoint, if (pairing) "pair" else profile.target.kind, profile.target.pin)
  }

  fun saveRoute(ref: String, text: String, proof: String, id: String, connectionId: String) = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    val binding = checkNotNull(profile.binding)
    val previous = profile.data.optJSONObject("vpn")
    val selection = verifiedVpn(profile.target, binding, text, proof, id, connectionId, previous?.getLong("routeRev") ?: 0)
    val rowsHash = Base64Url.sha256Base64Url(JSONObject(text.substringAfter('\n')).getJSONArray("routes").toString().toByteArray())
    if (previous?.getLong("routeRev") == selection.revision) check(previous.get("rowsHash") == rowsHash)
    val stored = JSONObject(selection.encode()).put("grantRev", binding.grantRev).put("rowsHash", rowsHash)
    write(ref, profile.data.put("vpn", stored))
  }

  private fun Profile.selectedVpn(): SelectedVpn? {
    val saved = data.optJSONObject("vpn") ?: return null
    if (saved.getLong("grantRev") != binding?.grantRev) return null
    check(saved.get("kind") == "systemVpn")
    return SelectedVpn(saved.getString("routeId"), saved.getLong("routeRev"),
      PersonalEndpoint.vpn(saved.getString("host"), saved.getInt("port")))
  }

  fun getRoute(ref: String): String? = synchronized(lock) { read(ref).selectedVpn()?.encode() }

  fun vpn(ref: String, id: String, revision: Long): PersonalRoute = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    val selected = checkNotNull(profile.selectedVpn())
    check(selected.id == id && selected.revision == revision)
    PersonalRoute(ref, selected.endpoint, profile.target.kind, profile.target.pin)
  }

  fun proposeAddress(ref: String, target: PersonalTarget, endpoint: String): PersonalRoute = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    check(target == profile.target && profile.binding != null)
    PersonalRoute(ref, PersonalEndpoint.parse(endpoint), target.kind, target.pin, changeAddress = true)
  }

  fun commitAddress(route: PersonalRoute) = synchronized(lock) {
    check(route.changeAddress && !route.endpoint.vpn)
    val profile = read(route.keyRef)
    profile.data.requireActiveBinding()
    check(profile.target.pin == route.pin && profile.target.kind == route.path && profile.binding?.grantRev != null)
    val updated = JSONObject(profile.data.getString("binding")).put("endpoint", route.endpoint.url("pair"))
    write(route.keyRef, profile.data.put("binding", updated.toString()))
  }

  fun sign(ref: String, text: String, flow: String): String = synchronized(lock) {
    val profile = read(ref)
    profile.data.requireActiveBinding()
    profile.target.checkProof(text, profile.identity.publicKeyB64url, checkNotNull(profile.binding), flow)
    identity(ref).signText(text)
  }

  fun getItem(ref: String, key: String): String? = synchronized(lock) {
    validatePersonalItem(key, null)
    val data = read(ref).data
    if (data.has(key)) data.getString(key) else null
  }

  fun setItem(ref: String, key: String, value: String?) = synchronized(lock) {
    validatePersonalItem(key, value)
    val profile = read(ref)
    profile.data.checkPersonalWrite(key, value, checkNotNull(profile.binding))
    if (value == null) profile.data.remove(key) else profile.data.put(key, value)
    write(ref, profile.data)
  }

  fun delete(ref: String) = synchronized(lock) {
    val alias = alias(ref)
    val file = File(root, "$alias.json")
    check(file.canonicalFile.parentFile == root.canonicalFile)
    identity(ref).deleteIdentity()
    val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (keys.containsAlias(alias)) keys.deleteEntry(alias)
    for (suffix in listOf(".bak", ".new", "")) {
      val part = File(file.path + suffix)
      check(!part.exists() || part.delete())
    }
    pendingRevocations.remove(ref)
    Unit
  }

  private companion object {
    val lock = Any()
    val pendingRevocations = mutableSetOf<String>()
    const val RECORD = "personal.v1"
  }
}
