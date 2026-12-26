package dev.dshmobile.nativemod

import java.security.MessageDigest

/** Notification actions are capabilities, never identities accepted from Intent extras. */
internal object NotificationActionPolicy {
  const val CHANNEL_TASKS = "cetus-session-results"
  const val CHANNEL_INTERACTIONS = "cetus-interactions"
  const val CHANNEL_CONNECTION = "cetus-background-connection"
  const val CHANNEL_BOT_MESSAGES = "cetus-bot-messages"

  const val LOCKSCREEN_PUBLIC_TITLE = "Cetus"
  const val LOCKSCREEN_PUBLIC_BODY = "有一条新通知"
  const val CONCEALED_TITLE = "Cetus"
  const val CONCEALED_BODY = "有一条新通知，打开应用查看"

  private val INTERACTION_KINDS = setOf(
    "approval",
    "question",
    "authorization",
    "device-authorization",
    "control-authorization",
    "control",
    "bot/confirm-request",
    "bot/group-confirm-request",
    "bot/task-attention",
    "aggregate",
  )

  private val CONNECTION_KINDS = setOf("connection", "offline")

  private val BOT_MESSAGE_KINDS = setOf(
    "bot/turn-ended",
    "bot/schedule-fired",
    "bot/task-result",
    "bot/group-message",
    "bot/group-mention",
    "bot-message",
  )

  fun valid(storedToken: String, suppliedToken: String, expiresAt: Long, now: Long): Boolean =
    storedToken.length >= 40 && suppliedToken.length == storedToken.length && expiresAt > now &&
      MessageDigest.isEqual(storedToken.toByteArray(Charsets.UTF_8), suppliedToken.toByteArray(Charsets.UTF_8))

  fun validRevision(revision: String?): Boolean = revision != null && revision.isNotBlank() && revision.length <= 128

  fun isQuickActionAllowed(action: String, locked: Boolean): Boolean =
    action == "open" || action == "stop" || !locked

  fun resolveChannelId(kind: String): String = when (kind) {
    in INTERACTION_KINDS -> CHANNEL_INTERACTIONS
    in CONNECTION_KINDS -> CHANNEL_CONNECTION
    in BOT_MESSAGE_KINDS -> CHANNEL_BOT_MESSAGES
    else -> CHANNEL_TASKS
  }

  /**
   * Resolves unlocked-state title/body only.
   * Lockscreen public version is always fixed to LOCKSCREEN_PUBLIC_TITLE / LOCKSCREEN_PUBLIC_BODY.
   */
  fun resolveDisplayContent(conceal: Boolean, title: String?, body: String?): Pair<String, String> =
    if (conceal) CONCEALED_TITLE to CONCEALED_BODY
    else (title?.takeIf { it.isNotBlank() } ?: CONCEALED_TITLE) to
      (body?.takeIf { it.isNotBlank() } ?: CONCEALED_BODY)
}
