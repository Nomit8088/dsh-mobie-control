package dev.dshmobile.nativemod

import java.util.UUID

internal fun eventTag(login: String, id: String) = "cetus:event:${CetusPushPolicy.digest(login).take(16)}:$id"
internal fun eventTags(login: String, event: String) = listOf(eventTag(login, event), eventTag(login, "agg:$event"))

/** Process-local navigation hints only. Never restore an action, binding, or authorization from disk. */
internal class ApprovalTapInbox(private val process: String) {
  private data class Hint(val login: String, val device: String, val boot: String, val expires: Long,
                          val target: String, val event: String, val destination: Map<String, String>)
  private val candidates = mutableMapOf<String, Hint>()
  private var pending: Hint? = null
  private var nonce = ""
  private var signedIn = false

  fun restore(record: Map<String, Any?>) {
    val epoch = record["processEpoch"] as? String ?: return
    if (epoch.isBlank() || epoch == process || record["actionId"] != "open") return
    val token = record["token"] as? String ?: return
    val login = record["loginKey"] as? String ?: return
    val device = record["deviceId"] as? String ?: return
    val boot = record["bootSignature"] as? String ?: return
    val expires = (record["expiresAt"] as? Number)?.toLong() ?: return
    val id = record["id"] as? String ?: return
    if (!CetusPushPolicy.fingerprint.matches(login) || device.isBlank() || boot.isBlank() ||
        record["platformTag"] != eventTag(login, id)) return
    if (id.startsWith("agg:")) {
      if (record["domain"] != "aggregate" || record["kind"] != "aggregate") return
    } else if (record["domain"] != "bot" || record["kind"] != "bot/confirm-request") return
    val raw = record["eventDestination"] as? Map<*, *> ?: return
    if (raw["kind"] != "bot-confirm") return
    val destination = listOf("kind", "nodeId", "botId", "threadId", "confirmId").associateWith { key ->
      (raw[key] as? String)?.takeIf { it.isNotBlank() && it.length <= 256 && it.none(Char::isISOControl) } ?: return
    }
    val target = "bot:${destination["nodeId"]}:${destination["botId"]}"
    val event = id.removePrefix("agg:")
    if (!CetusPushPolicy.isValidEventIdForTarget(target, event)) return
    candidates[CetusPushPolicy.digest(token)] = Hint(login, device, boot, expires, target, event, destination)
  }

  fun capture(token: String, device: String, boot: String, now: Long): Boolean {
    if (token.length !in 40..256) return false
    val hint = candidates.remove(CetusPushPolicy.digest(token)) ?: return false
    if (device != hint.device || boot != hint.boot || now >= hint.expires) return false
    pending = hint
    nonce = UUID.randomUUID().toString()
    return true
  }

  fun login(key: String?) {
    // A cold start can publish null while registration is still being verified.
    if (!signedIn && key == null) return
    signedIn = true
    candidates.values.removeAll { it.login != key }
    if (pending?.login != key) pending = null
  }

  fun hasPending() = pending != null

  fun drain(device: String, boot: String, now: Long, verified: (String) -> Boolean): Map<String, Any>? {
    val hint = pending ?: return null
    if (hint.device != device || hint.boot != boot || now >= hint.expires) {
      pending = null
      return null
    }
    if (!verified(hint.login)) return null
    return mapOf("id" to hint.event, "eventId" to nonce, "actionId" to "open-hint",
      "expiresAt" to hint.expires, "eventDestination" to hint.destination)
  }

  fun ack(ids: List<String>) { if (nonce in ids) pending = null }
  fun cancel(login: String, target: String, event: String) {
    fun matches(hint: Hint) = hint.login == login && hint.target == target && hint.event == event
    candidates.values.removeAll(::matches)
    if (pending?.let(::matches) == true) pending = null
  }
}
