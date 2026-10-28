package dev.dshmobile.nativemod

import java.security.MessageDigest

/** Notification actions are capabilities, never identities accepted from Intent extras. */
internal object NotificationActionPolicy {
  fun valid(storedToken: String, suppliedToken: String, expiresAt: Long, now: Long): Boolean =
    storedToken.length >= 40 && suppliedToken.length == storedToken.length && expiresAt > now &&
      MessageDigest.isEqual(storedToken.toByteArray(Charsets.UTF_8), suppliedToken.toByteArray(Charsets.UTF_8))

  fun validRevision(revision: String?): Boolean = revision != null && revision.isNotBlank() && revision.length <= 128

  fun isQuickActionAllowed(action: String, locked: Boolean): Boolean =
    action == "open" || action == "stop" || !locked
}
