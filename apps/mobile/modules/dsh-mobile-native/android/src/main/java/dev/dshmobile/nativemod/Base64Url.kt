/**
 * Base64URL (RFC 4648 §5, no padding) and SHA-256 helpers.
 *
 * Wire encoding is fixed by docs/protocol.md §14.1: nonces, public keys and Ed25519
 * signatures are base64url text without padding; `deviceId` is
 * `"d_" + lowercaseHex(sha256(rawEd25519PublicKey))[0:32]` (docs/protocol.md §3.1).
 */
package dev.dshmobile.nativemod

import android.util.Base64
import java.security.MessageDigest

internal object Base64Url {
  private const val NO_PADDING_URL_SAFE = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
  private val HEX_DIGITS = "0123456789abcdef".toCharArray()

  /** base64url without padding (URL-safe alphabet, no line breaks). */
  fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, NO_PADDING_URL_SAFE)

  /** Decodes base64url text; padding is optional as long as the input is URL-safe. */
  fun decode(text: String): ByteArray = Base64.decode(text, NO_PADDING_URL_SAFE)

  fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

  /** `base64url(sha256(bytes))`, the canonical pin format for `tlsFp`/SPKI fingerprints. */
  fun sha256Base64Url(bytes: ByteArray): String = encode(sha256(bytes))

  fun sha256HexLower(bytes: ByteArray): String {
    val digest = sha256(bytes)
    val out = StringBuilder(digest.size * 2)
    for (byte in digest) {
      val value = byte.toInt() and 0xff
      out.append(HEX_DIGITS[value ushr 4])
      out.append(HEX_DIGITS[value and 0x0f])
    }
    return out.toString()
  }
}
