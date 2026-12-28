/**
 * Ed25519 device identity for mobile/v1.
 *
 * Identity requirements (docs/protocol.md §3.1/§3.3.4, docs/security.md §5.1/§11):
 *  - private key never leaves secure native storage and is never sent to JavaScript;
 *  - public key is the raw 32-byte Ed25519 key, base64url without padding;
 *  - `deviceId = "d_" + lowercaseHex(sha256(rawPublicKey))[0:32]`;
 *  - signatures are raw 64-byte Ed25519, base64url without padding, computed in native code
 *    over the exact signing-context text defined by protocol §3.3.4.
 *
 * Storage strategy (P2):
 *  1. Preferred: AndroidKeyStore Ed25519 signing key. The public Android Keystore API exposes
 *     no Ed25519 key type up to API 36, so this is a best-effort attempt that falls back
 *     cleanly on any provider failure (see README "Fallback strategy").
 *  2. Fallback: software Ed25519 seed sealed with a non-exportable AndroidKeyStore
 *     AES-256-GCM key; only the sealed blob is persisted in app-private SharedPreferences.
 *     The seed exists in native memory only while signing and is zeroed afterwards.
 */
package dev.dshmobile.nativemod

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.bouncycastle.asn1.x509.SubjectPublicKeyInfo

internal data class DeviceIdentity(
  val deviceId: String,
  val publicKeyB64url: String,
  val storageMode: String
)

internal class IdentityNotInitializedException :
  Exception("device identity is not initialized; call ensureIdentity() first")

internal class IdentityStorageException(message: String, cause: Throwable? = null) :
  Exception(message, cause)

internal class DeviceIdentityStore(context: Context, personalRef: String? = null) {
  private val names = identityNames(personalRef)
  private val prefsFile = File(context.applicationInfo.dataDir, "shared_prefs/${names.preferences}.xml")
  private val prefs by lazy { context.applicationContext.getSharedPreferences(names.preferences, Context.MODE_PRIVATE) }

  /** Loads the persisted identity, generating it on first use (idempotent). */
  fun ensureIdentity(): DeviceIdentity = synchronized(lock) {
    loadIdentity() ?: createIdentity()
  }

  /** Current identity or null; never generates one (mirrors `contracts/crypto.ts`). */
  fun getIdentity(): DeviceIdentity? = synchronized(lock) { loadIdentity() }

  /** "Forget device" / reinstall flow: remove identity metadata and Keystore entries. */
  fun deleteIdentity() = synchronized(lock) {
    check(prefs.edit().clear().commit())
    deleteKeystoreEntry(names.signing)
    deleteKeystoreEntry(names.wrapping)
    Unit
  }

  /** Signs UTF-8 [context] with the device private key, returns base64url(raw 64B signature). */
  fun signText(context: String): String = synchronized(lock) {
    val identity = loadIdentity() ?: throw IdentityNotInitializedException()
    val message = context.toByteArray(Charsets.UTF_8)
    val signature = when (identity.storageMode) {
      MODE_ANDROID_KEYSTORE_ED25519 -> signWithKeystoreKey(message)
      else -> signWithSoftwareKey(message)
    }
    Base64Url.encode(signature)
  }

  /** Verifies a base64url Ed25519 signature over the UTF-8 text with a base64url public key. */
  fun verifyText(publicKeyB64url: String, context: String, signatureB64url: String): Boolean =
    SoftwareEd25519.verify(publicKeyB64url, context, signatureB64url)

  /** Cryptographically strong random bytes (used for nonces if JS ever needs them). */
  fun randomBytes(length: Int): ByteArray {
    require(length in 1..MAX_RANDOM_BYTES) { "length must be between 1 and $MAX_RANDOM_BYTES" }
    val bytes = ByteArray(length)
    SecureRandom().nextBytes(bytes)
    return bytes
  }

  // ---------------------------------------------------------------------------------------
  // Identity creation / loading
  // ---------------------------------------------------------------------------------------

  private fun createIdentity(): DeviceIdentity {
    val keystorePublicKey = tryCreateKeystoreEd25519Identity()
    if (keystorePublicKey != null) {
      return persist(
        publicKey = keystorePublicKey,
        storageMode = MODE_ANDROID_KEYSTORE_ED25519,
        sealedSeed = null
      )
    }

    val seed = ByteArray(ED25519_SEED_BYTES)
    SecureRandom().nextBytes(seed)
    try {
      val publicKey = SoftwareEd25519.publicKeyFromSeed(seed)
      val sealedSeed = sealSeed(seed)
      return persist(
        publicKey = publicKey,
        storageMode = MODE_SOFTWARE_KEYSTORE_WRAPPED,
        sealedSeed = sealedSeed
      )
    } finally {
      // P2 requirement: the raw seed must not linger in memory after identity creation.
      seed.fill(0)
    }
  }

  private fun persist(publicKey: ByteArray, storageMode: String, sealedSeed: String?): DeviceIdentity {
    val identity = DeviceIdentity(
      deviceId = deriveDeviceId(publicKey),
      publicKeyB64url = Base64Url.encode(publicKey),
      storageMode = storageMode
    )
    val editor = prefs.edit()
      .putString(KEY_STORAGE_MODE, storageMode)
      .putString(KEY_PUBLIC_KEY, identity.publicKeyB64url)
      .putString(KEY_DEVICE_ID, identity.deviceId)
      .putLong(KEY_CREATED_AT, System.currentTimeMillis())
    if (sealedSeed == null) {
      editor.remove(KEY_SEALED_SEED)
    } else {
      editor.putString(KEY_SEALED_SEED, sealedSeed)
    }
    if (!editor.commit()) {
      throw IdentityStorageException("failed to persist the device identity")
    }
    return identity
  }

  private fun loadIdentity(): DeviceIdentity? {
    // SharedPreferences repairs backups on open and can report a malformed XML file as empty.
    check(!File(prefsFile.path + ".bak").exists())
    val values = if (prefsFile.exists()) prefs.all else emptyMap<String, String>()
    if (values.isEmpty() && prefsFile.exists()) {
      check(prefsFile.length() in 1..512 && prefsFile.readText().substringAfter("?>").trim() == "<map />")
    }
    val store = androidKeyStore()
    return inspectDeviceMetadata(values, store.containsAlias(names.signing), store.containsAlias(names.wrapping)) { sealed ->
      if (sealed == null) {
        if (store.getKey(names.signing, null) !is PrivateKey) null
        else rawEd25519PublicKey(store.getCertificate(names.signing)?.publicKey?.encoded)
      } else {
        val seed = unsealSeed(sealed)
        try { SoftwareEd25519.publicKeyFromSeed(seed) } finally { seed.fill(0) }
      }
    }
  }

  private fun deriveDeviceId(publicKey: ByteArray): String =
    DEVICE_ID_PREFIX + Base64Url.sha256HexLower(publicKey).substring(0, DEVICE_ID_HEX_CHARS)

  // ---------------------------------------------------------------------------------------
  // Software Ed25519 + AndroidKeyStore AES-GCM seed sealing
  // ---------------------------------------------------------------------------------------

  private fun signWithSoftwareKey(message: ByteArray): ByteArray {
    val sealedSeed = prefs.getString(KEY_SEALED_SEED, null)
      ?: throw IdentityStorageException("sealed device seed is missing")
    val seed = try {
      unsealSeed(sealedSeed)
    } catch (error: Throwable) {
      throw IdentityStorageException("device seed cannot be unsealed (Keystore key missing)", error)
    }
    return try {
      SoftwareEd25519.sign(seed, message)
    } finally {
      seed.fill(0)
    }
  }

  private fun createWrapKey(): SecretKey {
    val keyStore = androidKeyStore()
    check(!keyStore.containsAlias(names.wrapping))

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      names.wrapping,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(AES_KEY_SIZE_BITS)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }

  private fun sealSeed(seed: ByteArray): String {
    val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, createWrapKey())
    val iv = cipher.iv
    check(iv.size == GCM_IV_BYTES) { "unexpected AES-GCM IV size ${iv.size}" }
    val ciphertext = cipher.doFinal(seed)
    val blob = ByteArray(iv.size + ciphertext.size)
    System.arraycopy(iv, 0, blob, 0, iv.size)
    System.arraycopy(ciphertext, 0, blob, iv.size, ciphertext.size)
    return SEALED_SEED_PREFIX + Base64Url.encode(blob)
  }

  private fun unsealSeed(sealedSeed: String): ByteArray {
    if (!sealedSeed.startsWith(SEALED_SEED_PREFIX)) {
      throw IdentityStorageException("unsupported sealed seed format")
    }
    val blob = Base64Url.decode(sealedSeed.substring(SEALED_SEED_PREFIX.length))
    if (blob.size <= GCM_IV_BYTES + GCM_TAG_BYTES) {
      throw IdentityStorageException("sealed device seed is truncated")
    }
    val iv = blob.copyOfRange(0, GCM_IV_BYTES)
    val ciphertext = blob.copyOfRange(GCM_IV_BYTES, blob.size)
    val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
    val key = androidKeyStore().getKey(names.wrapping, null) as? SecretKey
      ?: throw IdentityStorageException("device seed key is unavailable")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
    return cipher.doFinal(ciphertext)
  }

  // ---------------------------------------------------------------------------------------
  // Optional AndroidKeyStore Ed25519 path
  // ---------------------------------------------------------------------------------------

  /**
   * Best-effort hardware/Keystore-backed Ed25519 identity.
   *
   * `KeyProperties`/`KeyGenParameterSpec` define no Ed25519 key algorithm in the public
   * Android API (API 36 included), so this normally throws and the caller falls back to the
   * software key. It is kept so a future platform that adds Ed25519 automatically upgrades
   * the identity to a non-exportable Keystore key without an app change.
   */
  private fun tryCreateKeystoreEd25519Identity(): ByteArray? {
    if (Build.VERSION.SDK_INT < BUILD_VERSION_ANDROID_13) return null
    check(!androidKeyStore().containsAlias(names.signing))
    return try {
      val generator = KeyPairGenerator.getInstance("Ed25519", ANDROID_KEYSTORE)
      val spec = KeyGenParameterSpec.Builder(
        names.signing,
        KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
      )
        .setDigests(KeyProperties.DIGEST_NONE)
        .build()
      generator.initialize(spec)
      val keyPair = generator.generateKeyPair()
      // Prove the provider can actually sign before persisting this identity path.
      val prober = Signature.getInstance("Ed25519")
      prober.initSign(keyPair.private)
      prober.update(ByteArray(1))
      prober.sign()
      rawEd25519PublicKey(keyPair.public.encoded)
        ?: throw IdentityStorageException("Keystore Ed25519 SPKI is not a raw Ed25519 key")
    } catch (error: Throwable) {
      deleteKeystoreEntry(names.signing)
      null
    }
  }

  private fun signWithKeystoreKey(message: ByteArray): ByteArray {
    val privateKey = try {
      androidKeyStore().getKey(names.signing, null) as? PrivateKey
    } catch (error: Throwable) {
      throw IdentityStorageException("AndroidKeyStore Ed25519 key is unavailable", error)
    } ?: throw IdentityStorageException("AndroidKeyStore Ed25519 key is unavailable")

    return try {
      val signature = Signature.getInstance("Ed25519")
      signature.initSign(privateKey)
      signature.update(message)
      signature.sign()
    } catch (error: Throwable) {
      throw IdentityStorageException("AndroidKeyStore Ed25519 signing failed", error)
    }
  }

  /** Extracts the raw 32-byte Ed25519 key from a `SubjectPublicKeyInfo` DER structure. */
  private fun rawEd25519PublicKey(spkiDer: ByteArray?): ByteArray? {
    if (spkiDer == null) return null
    return try {
      val info = SubjectPublicKeyInfo.getInstance(spkiDer)
      if (info.algorithm.algorithm.id != "1.3.101.112") return null // RFC 8410 id-Ed25519
      val raw = info.publicKeyData.bytes
      if (raw.size == ED25519_PUBLIC_KEY_BYTES) raw else null
    } catch (error: Throwable) {
      null
    }
  }

  // ---------------------------------------------------------------------------------------
  // AndroidKeyStore helpers
  // ---------------------------------------------------------------------------------------

  private fun androidKeyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
    load(null)
  }

  private fun deleteKeystoreEntry(alias: String) {
    val keyStore = androidKeyStore()
    if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
  }

  companion object {
    private val lock = Any()
    const val MODE_ANDROID_KEYSTORE_ED25519 = "android-keystore-ed25519"
    const val MODE_SOFTWARE_KEYSTORE_WRAPPED = "software-ed25519-keystore-wrapped"

    const val KEY_STORAGE_MODE = "storageMode"
    const val KEY_PUBLIC_KEY = "publicKeyB64url"
    const val KEY_DEVICE_ID = "deviceId"
    const val KEY_SEALED_SEED = "sealedSeed"
    const val KEY_CREATED_AT = "createdAt"

    const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    const val AES_KEY_SIZE_BITS = 256
    const val GCM_IV_BYTES = 12
    const val GCM_TAG_BITS = 128
    const val GCM_TAG_BYTES = 16
    const val SEALED_SEED_PREFIX = "v1:"

    const val ED25519_SEED_BYTES = 32
    const val ED25519_PUBLIC_KEY_BYTES = 32

    const val DEVICE_ID_PREFIX = "d_"
    const val DEVICE_ID_HEX_CHARS = 32

    const val BUILD_VERSION_ANDROID_13 = 33
    const val MAX_RANDOM_BYTES = 4096
  }
}
