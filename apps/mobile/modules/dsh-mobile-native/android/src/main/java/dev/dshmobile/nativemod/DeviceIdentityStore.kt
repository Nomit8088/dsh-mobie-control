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

internal class DeviceIdentityStore(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val lock = Any()

  /** Loads the persisted identity, generating it on first use (idempotent). */
  fun ensureIdentity(): DeviceIdentity = synchronized(lock) {
    loadIdentity() ?: createIdentity()
  }

  /** Current identity or null; never generates one (mirrors `contracts/crypto.ts`). */
  fun getIdentity(): DeviceIdentity? = synchronized(lock) { loadIdentity() }

  /** "Forget device" / reinstall flow: remove identity metadata and Keystore entries. */
  fun deleteIdentity() = synchronized(lock) {
    prefs.edit().clear().commit()
    deleteKeystoreEntry(ED25519_KEY_ALIAS)
    deleteKeystoreEntry(WRAP_KEY_ALIAS)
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
    val storageMode = prefs.getString(KEY_STORAGE_MODE, null) ?: return null
    val publicKeyB64url = prefs.getString(KEY_PUBLIC_KEY, null) ?: return null
    val storedDeviceId = prefs.getString(KEY_DEVICE_ID, null) ?: return null

    val publicKey = try {
      Base64Url.decode(publicKeyB64url)
    } catch (error: Throwable) {
      return clearCorruptedIdentity()
    }
    if (publicKey.size != ED25519_PUBLIC_KEY_BYTES) return clearCorruptedIdentity()
    // Defensive check: deviceId must always be derived from the stored public key.
    if (deriveDeviceId(publicKey) != storedDeviceId) return clearCorruptedIdentity()

    if (storageMode == MODE_ANDROID_KEYSTORE_ED25519) {
      if (!androidKeyStore().containsAlias(ED25519_KEY_ALIAS)) return clearCorruptedIdentity()
      return DeviceIdentity(storedDeviceId, publicKeyB64url, storageMode)
    }

    val sealedSeed = prefs.getString(KEY_SEALED_SEED, null) ?: return clearCorruptedIdentity()
    // Self-check: the Keystore-wrapped seed must still decrypt. After uninstall/reinstall or a
    // backup restore the Keystore key is gone, which means the identity is unusable and the
    // device must re-pair (docs/security.md §5.4) - a new deviceId is the honest outcome.
    try {
      val seed = unsealSeed(sealedSeed)
      seed.fill(0)
    } catch (error: Throwable) {
      return clearCorruptedIdentity()
    }
    return DeviceIdentity(storedDeviceId, publicKeyB64url, MODE_SOFTWARE_KEYSTORE_WRAPPED)
  }

  private fun clearCorruptedIdentity(): DeviceIdentity? {
    prefs.edit().clear().commit()
    // The wrap key is kept: a fresh seed can be sealed with it again. Only the (unusable)
    // Ed25519 alias, if any, is removed.
    deleteKeystoreEntry(ED25519_KEY_ALIAS)
    return null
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

  private fun getOrCreateWrapKey(): SecretKey {
    val keyStore = androidKeyStore()
    (keyStore.getKey(WRAP_KEY_ALIAS, null) as? SecretKey)?.let { return it }

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      WRAP_KEY_ALIAS,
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
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateWrapKey())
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
    cipher.init(Cipher.DECRYPT_MODE, getOrCreateWrapKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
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
    return try {
      val keyStore = androidKeyStore()
      if (!keyStore.containsAlias(ED25519_KEY_ALIAS)) {
        val generator = KeyPairGenerator.getInstance("Ed25519", ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
          ED25519_KEY_ALIAS,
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
      } else {
        val certificate = keyStore.getCertificate(ED25519_KEY_ALIAS)
          ?: throw IdentityStorageException("Keystore Ed25519 alias has no certificate")
        rawEd25519PublicKey(certificate.publicKey.encoded)
          ?: throw IdentityStorageException("Keystore Ed25519 SPKI is not a raw Ed25519 key")
      }
    } catch (error: Throwable) {
      deleteKeystoreEntry(ED25519_KEY_ALIAS)
      null
    }
  }

  private fun signWithKeystoreKey(message: ByteArray): ByteArray {
    val privateKey = try {
      androidKeyStore().getKey(ED25519_KEY_ALIAS, null) as? PrivateKey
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
      val raw = SubjectPublicKeyInfo.getInstance(spkiDer).publicKeyData.bytes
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
    try {
      val keyStore = androidKeyStore()
      if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
    } catch (error: Throwable) {
      // Keystore may be temporarily unavailable; identity metadata removal already happened.
    }
  }

  private companion object {
    const val MODE_ANDROID_KEYSTORE_ED25519 = "android-keystore-ed25519"
    const val MODE_SOFTWARE_KEYSTORE_WRAPPED = "software-ed25519-keystore-wrapped"

    const val PREFS_NAME = "dsh_mobile_device_identity"
    const val KEY_STORAGE_MODE = "storageMode"
    const val KEY_PUBLIC_KEY = "publicKeyB64url"
    const val KEY_DEVICE_ID = "deviceId"
    const val KEY_SEALED_SEED = "sealedSeed"
    const val KEY_CREATED_AT = "createdAt"

    const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val WRAP_KEY_ALIAS = "dsh_mobile_device_seed_wrap_v1"
    const val ED25519_KEY_ALIAS = "dsh_mobile_device_ed25519_v1"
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
