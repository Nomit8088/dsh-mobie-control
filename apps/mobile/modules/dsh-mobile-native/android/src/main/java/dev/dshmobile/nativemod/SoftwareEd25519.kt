/**
 * Software Ed25519 (RFC 8032) signing/verification.
 *
 * docs/security.md §5.1 allows a software device key for P1/P2 as long as the private key
 * never leaves secure native storage or reaches JavaScript. This class only handles the raw
 * 32-byte seed; [DeviceIdentityStore] seals the seed with an AndroidKeyStore AES-256-GCM key
 * and zeroes it as soon as signing completes.
 *
 * BouncyCastle's lightweight API is used instead of a platform JCA algorithm because Android
 * Keystore/JCA has no guaranteed Ed25519 signing provider across minSdk..current API levels.
 */
package dev.dshmobile.nativemod

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

internal object SoftwareEd25519 {
  private const val SEED_BYTES = 32
  private const val PUBLIC_KEY_BYTES = 32
  private const val SIGNATURE_BYTES = 64

  fun publicKeyFromSeed(seed: ByteArray): ByteArray {
    require(seed.size == SEED_BYTES) { "Ed25519 seed must be $SEED_BYTES bytes" }
    return Ed25519PrivateKeyParameters(seed, 0).generatePublicKey().encoded
  }

  /** Returns the raw 64-byte Ed25519 signature over [message]. */
  fun sign(seed: ByteArray, message: ByteArray): ByteArray {
    require(seed.size == SEED_BYTES) { "Ed25519 seed must be $SEED_BYTES bytes" }
    val signer = Ed25519Signer()
    signer.init(true, Ed25519PrivateKeyParameters(seed, 0))
    signer.update(message, 0, message.size)
    return signer.generateSignature()
  }

  /**
   * Verifies a base64url signature over the UTF-8 text. Malformed keys/signatures or invalid
   * signatures return false instead of throwing so protocol verification code can map the
   * result to `auth/bad-proof` (docs/protocol.md §3.6).
   */
  fun verify(publicKeyB64url: String, text: String, signatureB64url: String): Boolean {
    return try {
      val publicKey = Base64Url.decode(publicKeyB64url)
      val signature = Base64Url.decode(signatureB64url)
      if (publicKey.size != PUBLIC_KEY_BYTES || signature.size != SIGNATURE_BYTES) {
        return false
      }
      val message = text.toByteArray(Charsets.UTF_8)
      val verifier = Ed25519Signer()
      verifier.init(false, Ed25519PublicKeyParameters(publicKey, 0))
      verifier.update(message, 0, message.size)
      verifier.verifySignature(signature)
    } catch (error: Throwable) {
      false
    }
  }
}
