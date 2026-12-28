package dev.dshmobile.nativemod

import android.app.Activity
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.AtomicFile
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/** Durable, app-private notification capabilities and an acknowledged action inbox. */
internal class CetusNotifications private constructor(private val context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "cetus-notifications-v1.json"))
  private var state = readState()
  private val listeners = CopyOnWriteArrayList<(Map<String, Any?>) -> Unit>()
  private val manager get() = context.getSystemService(NotificationManager::class.java)
  private val identity by lazy { DeviceIdentityStore(context) }
  private fun currentDeviceId(): String? = runCatching { identity.getIdentity()?.deviceId }.getOrNull()
  private val platformInbox by lazy { PlatformNotificationInbox.get(context) }

  fun addListener(listener: (Map<String, Any?>) -> Unit) { listeners.add(listener) }
  fun removeListener(listener: (Map<String, Any?>) -> Unit) { listeners.remove(listener) }

  private var allPlatformCleanupPending = true
  private val approvalTaps = ApprovalTapInbox(platformInbox.processEpoch)

  init {
    // A startup sweep can precede Activity intent capture. Keep only validated open coordinates in memory.
    val saved = records()
    for (token in saved.keys()) {
      val record = saved.optJSONObject(token) ?: continue
      if (record.has("eventDestination") && NotificationActionPolicy.valid(record.optString("token"), token,
          record.optLong("expiresAt"), System.currentTimeMillis())) approvalTaps.restore(record.toMap())
    }
  }

  @Synchronized fun createChannels() {
    runCatching { recoverPlatformCleanup() }
    ensureChannels()
  }

  fun ensureChannels() {
    if (Build.VERSION.SDK_INT < 26) return
    listOf(
      Triple(CHANNEL_TASKS, "会话结果", NotificationManager.IMPORTANCE_DEFAULT),
      Triple(CHANNEL_INTERACTIONS, "审批、提问与手机授权", NotificationManager.IMPORTANCE_HIGH),
      Triple(CHANNEL_BOT_MESSAGES, "Bot 与群聊消息", NotificationManager.IMPORTANCE_DEFAULT),
      Triple(CHANNEL_CONNECTION, "后台连接状态", NotificationManager.IMPORTANCE_LOW),
      Triple(CHANNEL_CONTROL, "手机查看与操作", NotificationManager.IMPORTANCE_LOW),
    ).forEach { (id, name, importance) ->
      manager.createNotificationChannel(NotificationChannel(id, name, importance).apply {
        lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        if (importance == NotificationManager.IMPORTANCE_LOW) { setSound(null, null); enableVibration(false) }
      })
    }
  }

  fun permission(canAskAgain: Boolean = false): Map<String, Any?> {
    createChannels()
    val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
    val channels = listOf(CHANNEL_TASKS, CHANNEL_INTERACTIONS, CHANNEL_BOT_MESSAGES, CHANNEL_CONNECTION, CHANNEL_CONTROL).associateWith { channelEnabled(it) }
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val restricted = Build.VERSION.SDK_INT >= 28 && (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isBackgroundRestricted
    return mapOf("granted" to enabled, "notificationsEnabled" to enabled, "canAskAgain" to canAskAgain, "backgroundRunning" to CetusBackgroundService.running,
      "channels" to channels, "backgroundRestricted" to restricted, "batteryOptimizationIgnored" to power.isIgnoringBatteryOptimizations(context.packageName))
  }

  fun showTestNotification(): String = try {
    ensureChannels()
    if (!channelEnabled(CHANNEL_TASKS)) {
      "blocked"
    } else {
      val notification = NotificationCompat.Builder(context, CHANNEL_TASKS)
        .setSmallIcon(R.drawable.ic_cetus_notification)
        .setContentTitle("Cetus 测试通知")
        .setContentText("这是一条本机测试通知。")
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setTimeoutAfter(30_000L)
        .build()
      manager.notify(6845, notification)
      "posted"
    }
  } catch (_: SecurityException) {
    "blocked"
  } catch (_: Exception) {
    "failed"
  }

  fun openSettings() {
    val intent = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }
  fun openBackgroundSettings() {
    context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }
  private fun channelEnabled(channel: String): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled() &&
    (Build.VERSION.SDK_INT < 26 || manager.getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE)

  @Synchronized fun show(raw: Map<String, Any?>) {
    createChannels()
    val id = text(raw, "id", 256)
    val kind = text(raw, "kind", 64)
    val channel = NotificationActionPolicy.resolveChannelId(kind)
    if (!channelEnabled(channel)) throw IllegalStateException("Notifications or this notification channel are disabled")
    // Only the producer's own accepted binding can publish a notification.
    val scope = PlatformNotificationInbox.scopeFromJson(mapToJson(raw["scope"]))
    val fence = PlatformNotificationInbox.fenceFromJson(mapToJson(raw["fence"]))
    check(!allPlatformCleanupPending && scope != null && fence != null && platformInbox.activeBinding(scope)?.fence == fence) {
      "Notification refused: binding unavailable"
    }
    require(text(raw, "hostId", 128) == scope.hostId && text(raw, "bindingId", 128) == scope.bindingId) {
      "Notification host and binding must match the source scope"
    }
    val tag = platformTag(scope, fence, id)
    val payload = JSONObject()
      .put("id", id).put("hostId", scope.hostId).put("bindingId", scope.bindingId).put("kind", kind)
      .put("scope", PlatformNotificationInbox.scopeToJson(scope))
      .put("fence", PlatformNotificationInbox.fenceToJson(fence))
      .put("bootSignature", platformInbox.currentBootSignature())
      .put("processEpoch", platformInbox.processEpoch).put("platformTag", tag)
    (raw["accessRevision"] as? Number)?.let {
      val accessRevision = it.toLong()
      require(accessRevision in 0..9_007_199_254_740_991L && it.toDouble() == accessRevision.toDouble()) { "Invalid access revision" }
      payload.put("accessRevision", accessRevision)
    }
    for (key in listOf("sessionId", "pendingId")) (raw[key] as? String)?.let { require(it.length in 1..256); payload.put(key, it) }
    val sessionId = payload.optString("sessionId").takeIf { it.isNotEmpty() }
    val revision = raw["revision"] as? String
    if (revision != null) {
      require(NotificationActionPolicy.validRevision(revision)) { "Invalid notification revision" }
      payload.put("revision", revision)
    }
    require((raw["actions"] as? List<*>)?.isNotEmpty() != true || NotificationActionPolicy.validRevision(revision)) { "Actionable notifications require a revision" }
    val expiresAt = ((raw["expiresAt"] as? Number)?.toLong() ?: (System.currentTimeMillis() + 86_400_000L)).coerceAtMost(System.currentTimeMillis() + 86_400_000L)
    require(expiresAt > System.currentTimeMillis()) { "Notification is already expired" }
    val staged = LinkedHashMap<String, JSONObject>()
    val conceal = raw["conceal"] == true
    val rawTitle = if (conceal) null else text(raw, "title", 512, true)
    val rawBody = if (conceal) null else text(raw, "body", 2048, true)
    val (title, body) = NotificationActionPolicy.resolveDisplayContent(conceal, rawTitle, rawBody)
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_cetus_notification)
      .setContentTitle(title).setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(
        NotificationCompat.Builder(context, channel)
          .setSmallIcon(R.drawable.ic_cetus_notification)
          .setContentTitle(NotificationActionPolicy.LOCKSCREEN_PUBLIC_TITLE)
          .setContentText(NotificationActionPolicy.LOCKSCREEN_PUBLIC_BODY)
          .build(),
      )
      .setAutoCancel(true).setOnlyAlertOnce(true)
      .setContentIntent(pending(payload, "open", expiresAt, activity = true, staged = staged))
    if (Build.VERSION.SDK_INT >= 26) builder.setTimeoutAfter(expiresAt - System.currentTimeMillis())
    val actions = if (conceal) emptyList() else raw["actions"] as? List<*> ?: emptyList<Any>()
    require(actions.size <= 3) { "At most three notification actions are supported" }
    val actionIds = mutableListOf("open")
    val seen = mutableSetOf<String>()
    actions.forEach { value ->
      val action = value as? Map<*, *> ?: throw IllegalArgumentException("Invalid notification action")
      val actionId = action["id"] as? String ?: throw IllegalArgumentException("Action id is required")
      require(actionId.length in 1..128 && actionId != "open" && seen.add(actionId)) { "Duplicate or invalid action" }
      val label = (action["label"] as? String)?.takeIf { it.isNotBlank() && it.length <= 64 } ?: throw IllegalArgumentException("Action label is required")
      actionIds.add(actionId)
      builder.addAction(NotificationCompat.Action.Builder(0, label, pending(payload, actionId, expiresAt, activity = false, staged = staged))
        .setAuthenticationRequired(true).build())
    }
    pruneExpiredRecords()
    val retainedCount = records().keys().asSequence().count { records().optJSONObject(it)?.optString("platformTag") != tag }
    check(retainedCount + staged.size <= MAX_TOKENS) { "Too many active notifications" }
    val publish = {
      check(platformInbox.record(scope, fence, id, kind, actionIds, System.currentTimeMillis(), expiresAt, sessionId)) {
        "Notification refused: source or session is no longer active"
      }
      removeTokens { it.optString("platformTag") == tag }
      staged.forEach { (token, record) -> records().put(token, record) }
      persist()
      manager.notify(tag, 1, builder.build())
    }
    val pushEventId = raw["pushEventId"] as? String
    if (pushEventId == null) publish() else CetusPushNotifications.get(context).publishOnline(scope, pushEventId, publish)
  }

  /**
   * Posts a desensitized system notification driven by the unified gateway event stream
   * (`mode = "events"`). Does not require a DSH computer binding; gated strictly by the
   * current verified loginKey, processEpoch, bootSignature, expiry, and 605s push dedup ledger.
   */
  @Synchronized fun showEventNotification(raw: Map<String, Any?>): String {
    createChannels()
    val id = text(raw, "id", 256)
    val loginKey = text(raw, "loginKey", 256)
    val domain = text(raw, "domain", 32)
    require(domain in EVENT_DOMAINS) { "Invalid event notification domain" }
    val kind = text(raw, "kind", 64)
    val channel = NotificationActionPolicy.resolveChannelId(kind)
    if (!channelEnabled(channel)) return "blocked"
    if (allPlatformCleanupPending || !platformInbox.isVerifiedEventsLogin(loginKey)) return "refused"
    val now = System.currentTimeMillis()
    val expiresAt = ((raw["expiresAt"] as? Number)?.toLong() ?: (now + 86_400_000L)).coerceAtMost(now + 86_400_000L)
    if (expiresAt <= now) return "refused"
    val destination = sanitizeEventDestination(mapToJson(raw["destination"]))
      ?: throw IllegalArgumentException("Invalid event notification destination")
    val skipDedup = raw["skipDedup"] == true
    if (!skipDedup && domain != "aggregate") {
      val eventId = (raw["eventId"] as? String)?.takeIf { it.isNotBlank() && it.length <= 256 } ?: id
      val rawTargetKey = (raw["targetKey"] as? String)?.takeIf { it.isNotBlank() && it.length <= 256 }
      if (rawTargetKey != null) {
        val nativeTarget = if (rawTargetKey.startsWith("host:")) rawTargetKey.removePrefix("host:") else rawTargetKey
        if (CetusPushPolicy.isValidTarget(nativeTarget) && CetusPushPolicy.isValidEventIdForTarget(nativeTarget, eventId)) {
          if (!CetusPushNotifications.get(context).claimOnlineEvent(loginKey, nativeTarget, eventId)) {
            return "deduped"
          }
        }
      }
    }
    val tag = eventTag(loginKey, id)
    val payload = JSONObject()
      .put("id", id)
      .put("hostId", "")
      .put("bindingId", "")
      .put("kind", kind)
      .put("domain", domain)
      .put("loginKey", loginKey)
      .put("eventDestination", destination)
      .put("eventTargetKey", raw["targetKey"] as? String)
      .put("bootSignature", platformInbox.currentBootSignature())
      .put("processEpoch", platformInbox.processEpoch)
      .put("platformTag", tag)
    val conceal = raw["conceal"] == true
    val rawTitle = if (conceal) null else text(raw, "title", 512, true)
    val rawBody = if (conceal) null else text(raw, "body", 2048, true)
    val (title, body) = NotificationActionPolicy.resolveDisplayContent(conceal, rawTitle, rawBody)
    val staged = LinkedHashMap<String, JSONObject>()
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_cetus_notification)
      .setContentTitle(title).setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(
        NotificationCompat.Builder(context, channel)
          .setSmallIcon(R.drawable.ic_cetus_notification)
          .setContentTitle(NotificationActionPolicy.LOCKSCREEN_PUBLIC_TITLE)
          .setContentText(NotificationActionPolicy.LOCKSCREEN_PUBLIC_BODY)
          .build(),
      )
      .setAutoCancel(true).setOnlyAlertOnce(true)
      .setContentIntent(pending(payload, "open", expiresAt, activity = true, staged = staged))
    if (domain == "aggregate" && raw["silent"] == true) builder.setSilent(true)
    if (Build.VERSION.SDK_INT >= 26) builder.setTimeoutAfter(expiresAt - now)
    pruneExpiredRecords()
    val retainedCount = records().keys().asSequence().count { records().optJSONObject(it)?.optString("platformTag") != tag }
    check(retainedCount + staged.size <= MAX_TOKENS) { "Too many active notifications" }
    check(!allPlatformCleanupPending && platformInbox.isVerifiedEventsLogin(loginKey)) { "Event notification refused: login unavailable" }
    removeTokens { it.optString("platformTag") == tag }
    staged.forEach { (token, record) -> records().put(token, record) }
    persist()
    manager.notify(tag, 1, builder.build())
    return "posted"
  }

  private fun sanitizeEventDestination(raw: JSONObject?): JSONObject? {
    if (raw == null) return null
    val kind = raw.optString("kind").takeIf { it in EVENT_DEST_KINDS } ?: return null
    val out = JSONObject().put("kind", kind)
    fun copyId(key: String, required: Boolean): Boolean {
      val value = raw.opt(key)
      if (value == null || value === JSONObject.NULL) return !required
      if (value !is String || value.isEmpty() || value.length > 256 || value.any(Char::isISOControl)) return false
      out.put(key, value)
      return true
    }
    return when (kind) {
      "dsh-session" -> if (copyId("hostId", true) && copyId("sessionId", true)) out else null
      "dsh-pending" -> {
        val pendingKind = raw.optString("pendingKind")
        if (pendingKind !in setOf("approval", "question")) return null
        if (!copyId("hostId", true) || !copyId("sessionId", true) || !copyId("pendingId", true)) return null
        out.put("pendingKind", pendingKind)
      }
      "bot-chat" -> if (copyId("nodeId", true) && copyId("botId", true) && copyId("threadId", false)) out else null
      "bot-confirm" -> if (copyId("nodeId", true) && copyId("botId", true) && copyId("confirmId", true) && copyId("threadId", false)) out else null
      "bot-group" -> {
        val shared = raw.opt("shared") as? Boolean ?: return null
        if (!copyId("nodeId", true) || !copyId("groupId", true) || !copyId("confirmId", false)) return null
        if (shared && out.has("confirmId")) return null
        out.put("shared", shared)
      }
      else -> null
    }
  }

  @Synchronized fun cancelEventNotification(raw: Map<String, Any?>): Boolean {
    val login = text(raw, "loginKey", 256)
    val event = text(raw, "eventId", 256)
    val target = text(raw, "targetKey", 256)
    if (allPlatformCleanupPending || !platformInbox.isVerifiedEventsLogin(login)) return false
    val tags = eventTags(login, event)
    val matched = mutableSetOf<String>()
    fun matches(record: JSONObject): Boolean {
      val tag = record.optString("platformTag")
      if (tag !in tags || record.optString("loginKey") != login || !record.has("eventDestination")) return false
      if (record.optString("eventTargetKey") != target) return false
      matched.add(tag)
      return true
    }
    removeTokens(::matches)
    purgeQueued(::matches)
    approvalTaps.cancel(login, target, event)
    persist()
    val visible = manager.activeNotifications.any { it.id == 1 && it.tag in matched }
    matched.forEach { manager.cancel(it, 1) }
    return visible
  }

  @Synchronized fun cancel(id: String) {
    invalidateRecords(id)
    persist()
    manager.cancel("cetus:$id", 1)
  }

  private fun records(): JSONObject = state.optJSONObject("records") ?: JSONObject().also { state.put("records", it) }
  private fun inbox(): JSONArray = state.optJSONArray("inbox") ?: JSONArray().also { state.put("inbox", it) }
  private fun invalidateRecords(id: String) = removeTokens { !it.has("platformTag") && it.optString("id") == id }

  private fun removeTokens(matches: (JSONObject) -> Boolean) {
    val tokens = records()
    tokens.keys().asSequence().filter { tokens.optJSONObject(it)?.let(matches) ?: true }.toList().forEach(tokens::remove)
  }

  private fun pruneExpiredRecords() {
    val now = System.currentTimeMillis()
    removeTokens { it.optLong("expiresAt") <= now }
  }

  private fun pending(payload: JSONObject, actionId: String, expiresAt: Long, activity: Boolean,
                      staged: MutableMap<String, JSONObject>? = null): PendingIntent {
    val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val token = Base64Url.encode(bytes)
    val deviceId = currentDeviceId().orEmpty()
    check(staged == null || deviceId.isNotEmpty()) { "Notification device identity unavailable" }
    val record = JSONObject(payload.toString()).put("token", token).put("actionId", actionId)
      .put("expiresAt", expiresAt).put("deviceId", deviceId)
    if (staged != null) staged[token] = record else {
      pruneExpiredRecords()
      require(records().length() < MAX_TOKENS) { "Too many active notifications" }
      records().put(token, record)
    }
    val uri = Uri.Builder().scheme("dshmobile").authority("notification-action").appendPath(token).build()
    val intent = if (activity) context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      ?: throw IllegalStateException("Application launcher unavailable")
      else Intent(context, CetusNotificationActionReceiver::class.java).setAction("${context.packageName}.NOTIFICATION_ACTION")
    intent.data = uri
    intent.putExtra("cetusNotificationToken", token)
    return if (activity) PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      else PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** The Activity is launched directly by its PendingIntent, never by a broadcast trampoline. */
  fun captureActivityIntent(intent: Intent?) {
    if (intent?.data?.scheme != "dshmobile" || intent.data?.host != "notification-action") return
    val token = intent.getStringExtra("cetusNotificationToken") ?: return
    if (intent.data?.lastPathSegment != token) return
    try { receive(token, content = true) }
    finally { intent.removeExtra("cetusNotificationToken") }
  }

  @Synchronized fun receive(token: String, content: Boolean = false) {
    val deviceId = currentDeviceId() ?: return
    if (content && approvalTaps.capture(token, deviceId,
        platformInbox.currentBootSignature(), System.currentTimeMillis())) {
      pendingApprovalHint()?.let(::emit)
      return
    }
    val record = records().optJSONObject(token) ?: return
    if (!NotificationActionPolicy.valid(record.optString("token"), token, record.optLong("expiresAt"), System.currentTimeMillis())) return
    val actionId = record.optString("actionId")
    if (content != (actionId == "open") || !canDeliverAction(record, System.currentTimeMillis())) return
    if (record.optString("deviceId") != deviceId) return
    val locked = (context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
    if (!NotificationActionPolicy.isQuickActionAllowed(actionId, locked)) {
      Toast.makeText(context, "请解锁手机后再处理授权或提问", Toast.LENGTH_SHORT).show()
      return
    }
    // Consume all sibling choices atomically with appending the action, so allow/deny cannot both win.
    val tag = record.getString("platformTag")
    removeTokens { it.optString("platformTag") == tag }
    val action = JSONObject(record.toString()).removeSecrets()
      .put("eventId", UUID.randomUUID().toString()).put("createdAt", System.currentTimeMillis())
    appendAction(action)
    persist()
    manager.cancel(tag, 1)
    emit(action.toPublicAction())
  }

  private fun pendingApprovalHint(): Map<String, Any>? = if (allPlatformCleanupPending || !approvalTaps.hasPending()) null else
    approvalTaps.drain(currentDeviceId().orEmpty(), platformInbox.currentBootSignature(),
      System.currentTimeMillis(), platformInbox::isVerifiedEventsLogin)

  @Synchronized fun drain(): List<Map<String, Any?>> {
    val now = System.currentTimeMillis()
    val count = inbox().length()
    purgeQueued { !isLifecycle(it) && !canDeliverAction(it, now) }
    if (inbox().length() != count) persist()
    return listOfNotNull(pendingApprovalHint()) + (0 until inbox().length()).mapNotNull { inbox().optJSONObject(it)?.toPublicAction() }
  }

  private fun canDeliverAction(action: JSONObject, now: Long): Boolean =
    if (action.has("eventDestination")) canDeliverEventAction(action, now) else canDeliverPlatformAction(action, now)

  private fun canDeliverEventAction(action: JSONObject, now: Long): Boolean {
    if (allPlatformCleanupPending || action.optString("processEpoch") != platformInbox.processEpoch ||
      action.optString("bootSignature") != platformInbox.currentBootSignature() || action.optLong("expiresAt") <= now) return false
    val loginKey = action.optString("loginKey").takeIf { it.isNotEmpty() } ?: return false
    return platformInbox.isVerifiedEventsLogin(loginKey) && sanitizeEventDestination(action.optJSONObject("eventDestination")) != null
  }

  private fun canDeliverPlatformAction(action: JSONObject, now: Long): Boolean {
    if (allPlatformCleanupPending || action.optString("processEpoch") != platformInbox.processEpoch ||
      action.optString("bootSignature") != platformInbox.currentBootSignature() || action.optLong("expiresAt") <= now) return false
    val scope = PlatformNotificationInbox.scopeFromJson(action.optJSONObject("scope")) ?: return false
    val fence = PlatformNotificationInbox.fenceFromJson(action.optJSONObject("fence")) ?: return false
    return platformInbox.activeBinding(scope)?.fence == fence &&
      action.optString("hostId") == scope.hostId && action.optString("bindingId") == scope.bindingId &&
      !platformInbox.isSessionRetired(scope, fence, action.optString("sessionId").takeIf { it.isNotEmpty() })
  }

  private fun isLifecycle(action: JSONObject): Boolean = !action.has("scope") && !action.has("fence") && !action.has("eventDestination") &&
    action.optString("kind") in setOf("background-stopped", "control-stopped")

  private fun appendAction(action: JSONObject) {
    val previous = inbox()
    val next = JSONArray()
    for (i in maxOf(0, previous.length() - MAX_QUEUED_ACTIONS + 1) until previous.length()) {
      previous.optJSONObject(i)?.let(next::put)
    }
    state.put("inbox", next.put(action))
  }

  @Synchronized fun ack(ids: List<String>) {
    approvalTaps.ack(ids)
    val accepted = ids.toSet()
    val next = JSONArray()
    for (i in 0 until inbox().length()) inbox().optJSONObject(i)?.let { if (it.optString("eventId") !in accepted) next.put(it) }
    state.put("inbox", next); persist()
  }

  @Synchronized fun backgroundStopped() {
    val action = JSONObject(mapOf("eventId" to UUID.randomUUID().toString(), "id" to "background-runtime", "hostId" to "", "bindingId" to "",
      "kind" to "background-stopped", "actionId" to "stopped", "createdAt" to System.currentTimeMillis()))
    appendAction(action); persist(); emit(action.toMap())
  }

  @Synchronized fun controlStopped(taskId: String, sourceId: String) {
    val action = JSONObject(mapOf("eventId" to UUID.randomUUID().toString(), "id" to "control:$taskId", "hostId" to "", "bindingId" to "",
      "kind" to "control-stopped", "actionId" to "stop", "taskId" to taskId, "sourceId" to sourceId, "createdAt" to System.currentTimeMillis()))
    appendAction(action); persist(); emit(action.toMap())
  }

  fun showControl(taskId: String, sourceId: String, mode: String) {
    createChannels()
    if (!channelEnabled(CHANNEL_CONTROL)) return // The mandatory accessibility banner remains visible.
    val payload = JSONObject(mapOf("id" to "control:$taskId", "hostId" to "", "bindingId" to "", "kind" to "control-stop", "taskId" to taskId, "sourceId" to sourceId))
    synchronized(this) {
      invalidateRecords("control:$taskId")
      val stop = pending(payload, "stop", System.currentTimeMillis() + 86_400_000L, false)
      persist()
      val notification = NotificationCompat.Builder(context, CHANNEL_CONTROL)
        .setSmallIcon(if (mode == "act") R.drawable.ic_cetus_act else R.drawable.ic_cetus_view)
        .setContentTitle(if (mode == "act") "Cetus 正在操作手机" else "Cetus 正在查看屏幕")
        .setContentText("点击“立即停止”可撤销当前任务的手机访问")
        .setOngoing(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .addAction(0, "立即停止", stop).build()
      manager.notify("cetus:control:$taskId", 1, notification)
    }
  }

  @Synchronized fun receiveControlStop(token: String): Boolean {
    val record = records().optJSONObject(token) ?: return false
    if (record.optString("kind") != "control-stop") return false
    if (!NotificationActionPolicy.valid(record.optString("token"), token, record.optLong("expiresAt"), System.currentTimeMillis())) return true
    if (record.optString("deviceId") != currentDeviceId().orEmpty()) return true
    val task = record.getString("taskId"); val source = record.getString("sourceId")
    DeviceControlRuntime.existing()?.stopTask(task) // Native authority is revoked before emitting anything to JS.
    cancel("control:$task")
    controlStopped(task, source)
    return true
  }

  private fun emit(action: Map<String, Any?>) { listeners.forEach { listener -> runCatching { listener(action) } } }
  private fun readState(): JSONObject = runCatching {
    file.openRead().use { JSONObject(it.bufferedReader().readText()) }
  }.getOrElse { JSONObject() }

  private fun persist() {
    val stream = try { file.startWrite() } catch (error: Exception) {
      state = readState()
      throw error
    }
    try {
      stream.write(state.toString().toByteArray(Charsets.UTF_8))
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      state = readState()
      throw error
    }
  }
  private fun text(raw: Map<String, Any?>, key: String, max: Int, blank: Boolean = false): String =
    (raw[key] as? String)?.takeIf { it.length <= max && (blank || it.isNotBlank()) }
      ?: throw IllegalArgumentException("Invalid notification $key")
  /** Coerce a JS bridge value (JSONObject/Map/String) into a JSONObject for scope/fence parsing. */
  private fun mapToJson(value: Any?): JSONObject? = when (value) {
    null -> null
    is JSONObject -> value
    is Map<*, *> -> JSONObject().also { out -> value.forEach { (k, v) -> if (k is String) out.put(k, v) } }
    is String -> runCatching { JSONObject(value) }.getOrNull()
    else -> null
  }
  private fun JSONObject.removeSecrets(): JSONObject { remove("token"); remove("deviceId"); return this }
  private fun JSONObject.toPublicAction(): Map<String, Any?> = toMap().filterKeys { it != "processEpoch" && it != "platformTag" && it != "loginKey" }
  private fun JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { key -> serializable(opt(key)) }
  private fun serializable(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { serializable(value.opt(it)) }
    is JSONArray -> (0 until value.length()).map { serializable(value.opt(it)) }
    else -> value
  }

  // ---- platform scope lifecycle (native entrypoints for the Expo module / headless) ----

  @Synchronized fun setPlatformLogin(loginKey: String?, onChanged: () -> Unit = {}): Boolean {
    require(loginKey == null || loginKey.isNotBlank() && loginKey.length <= 256) { "Invalid platform notification login key" }
    return runCatching {
      if (platformInbox.setLogin(loginKey)) {
        approvalTaps.login(loginKey)
        allPlatformCleanupPending = true
        onChanged()
      }
      recoverPlatformCleanup()
      pendingApprovalHint()?.let(::emit)
    }.isSuccess
  }

  @Synchronized fun bindPlatformScope(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence,
                                      loginKey: String? = null, freshProof: Boolean = false): Boolean {
    recoverPlatformCleanup()
    val previous = platformInbox.activeBinding(scope) ?: if (loginKey == null) {
      platformInbox.activeBinding(platformInbox.activeScope())
    } else null
    if (!platformInbox.bind(scope, fence, loginKey, freshProof)) return false
    if (previous != null && (previous.scope != scope || previous.fence != fence)) {
      queueBindingCleanup(previous.scope, previous.fence)
    }
    return true
  }

  @Synchronized fun clearPlatformScope(): Boolean {
    approvalTaps.login(null)
    platformInbox.clearActiveScopes()
    allPlatformCleanupPending = true
    return runCatching { recoverPlatformCleanup() }.isSuccess
  }

  @Synchronized fun unbindPlatformScope(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean {
    platformInbox.clearBinding(scope, fence)
    return queueBindingCleanup(scope, fence)
  }

  @Synchronized fun cancelPlatformNotification(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence,
                                               id: String): Boolean {
    require(id.isNotBlank() && id.length <= 256) { "Invalid notification id" }
    if (platformInbox.activeBinding(scope)?.fence != fence) return false
    val tag = platformTag(scope, fence, id)
    removeTokens { it.optString("platformTag") == tag }
    purgeQueued { it.optString("platformTag") == tag }
    persist()
    manager.cancel(tag, 1)
    platformInbox.clearRecord(scope, fence, id)
    return true
  }

  @Synchronized fun retirePlatformSession(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence, sessionId: String): Boolean {
    require(sessionId.length in 1..256) { "Invalid sessionId" }
    platformInbox.markSessionRetired(scope, fence, sessionId)
    fun matchesSession(entry: JSONObject): Boolean = PlatformNotificationActionPolicy.matchesSession(scope, fence, sessionId,
      PlatformNotificationInbox.scopeFromJson(entry.optJSONObject("scope")),
      PlatformNotificationInbox.fenceFromJson(entry.optJSONObject("fence")), entry.optString("sessionId"))
    val visibleIds = platformInbox.sessionRecordIds(scope, fence, sessionId).toMutableSet()
    for (token in records().keys().asSequence()) {
      val record = records().optJSONObject(token) ?: continue
      if (matchesSession(record)) visibleIds.add(record.getString("id"))
    }
    removeTokens(::matchesSession)
    purgeQueued(::matchesSession)
    visibleIds.forEach { manager.cancel(platformTag(scope, fence, it), 1) }
    persist()
    visibleIds.forEach { platformInbox.clearRecord(scope, fence, it) }
    return true
  }

  private val pendingBindingCleanup = LinkedHashSet<String>()

  private fun queueBindingCleanup(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean {
    val prefix = PlatformNotificationBindings.tagPrefix(scope, fence)
    pendingBindingCleanup.add(prefix)
    return runCatching { recoverPlatformCleanup() }.isSuccess
  }

  private fun platformTag(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence, id: String): String =
    PlatformNotificationBindings.tagPrefix(scope, fence) + id

  private fun recoverPlatformCleanup() {
    if (allPlatformCleanupPending) {
      // The installed process never accepts previous process capabilities, including v1 tokens.
      // Sweep the Android notifications by namespace so even evicted metadata can be cancelled.
      cancelVisible { it.startsWith("cetus:") && !it.startsWith("cetus:control:") }
      removeTokens { it.optString("kind") != "control-stop" || it.has("scope") || it.has("platformTag") }
      purgeQueued { !isLifecycle(it) }
      persist()
      check(platformInbox.persistCleanup()) { "Platform notification cleanup could not be persisted" }
      allPlatformCleanupPending = false
      pendingBindingCleanup.clear()
    }
    platformInbox.recoverPendingRetirements { scope -> cancelPlatformPrefix(PlatformNotificationBindings.tagPrefix(scope)) }
    for (prefix in pendingBindingCleanup.toList()) {
      cancelPlatformPrefix(prefix)
      pendingBindingCleanup.remove(prefix)
    }
  }

  private fun cancelPlatformPrefix(prefix: String) {
    cancelVisible { it.startsWith(prefix) }
    removeTokens { it.optString("platformTag").startsWith(prefix) }
    purgeQueued { it.optString("platformTag").startsWith(prefix) }
    persist()
  }

  private fun cancelVisible(matches: (String) -> Boolean) {
    manager.activeNotifications.forEach { notification ->
      val tag = notification.tag ?: return@forEach
      if (notification.id == 1 && matches(tag)) manager.cancel(tag, notification.id)
    }
  }

  private fun purgeQueued(matches: (JSONObject) -> Boolean) {
    val survivors = JSONArray()
    val queued = inbox()
    for (i in 0 until queued.length()) {
      val entry = queued.optJSONObject(i) ?: continue
      if (!matches(entry)) survivors.put(entry)
    }
    state.put("inbox", survivors)
  }

  /**
   * Durably record that this install is configured for the platform, without publishing an active
   * binding. Called at configured startup so untagged headless entrypoints after a cold start are
   * treated as configured (fence), never as legacy.
   */
  fun markPlatformConfigured(): Boolean = platformInbox.markConfigured()

  fun activePlatformScope(): PlatformNotificationActionPolicy.Scope? = platformInbox.activeScope()

  /**
   * Durably retire a scope FIRST, then cancel its visible notifications and clear
   * its records. Safe to call repeatedly and after a crash (idempotent marker).
   */
  @Synchronized fun retirePlatformScope(scope: PlatformNotificationActionPolicy.Scope, categories: List<String>): PlatformNotificationInbox.RetirementOutcome {
    val outcome = platformInbox.retire(scope, categories) { cancelPlatformPrefix(PlatformNotificationBindings.tagPrefix(it)) }
    if (outcome.retired && allPlatformCleanupPending) runCatching { recoverPlatformCleanup() }
    return outcome
  }

  @Synchronized fun headlessDecision(
    origin: PlatformHeadlessFence.Origin,
    incomingScope: PlatformNotificationActionPolicy.Scope?,
    incomingFence: PlatformNotificationActionPolicy.Fence?,
    bootId: String,
    credentialsAvailable: Boolean = true,
    deviceLocked: Boolean = false,
    actionRequiresUserPresence: Boolean = false,
  ): PlatformHeadlessFence.Decision {
    val binding = platformInbox.activeBinding(incomingScope)
    if (incomingFence != null && binding != null && incomingFence.bootId != binding.fence.bootId) {
      return PlatformHeadlessFence.fence("stale-boot")
    }
    return PlatformHeadlessFence.decide(PlatformHeadlessFence.Input(
      origin = origin,
      incomingScope = incomingScope,
      incomingFence = incomingFence,
      activeScope = binding?.scope,
      activeFence = binding?.fence,
      retiredScopeKeys = platformInbox.retiredScopeKeys(),
      bootId = bootId,
      credentialsAvailable = credentialsAvailable,
      deviceLocked = deviceLocked,
      actionRequiresUserPresence = actionRequiresUserPresence,
    ))
  }

  companion object {
    private const val MAX_TOKENS = 1024
    private const val MAX_QUEUED_ACTIONS = 1024
    private val EVENT_DOMAINS = setOf("dsh", "bot", "bot-group", "aggregate")
    private val EVENT_DEST_KINDS = setOf("dsh-session", "dsh-pending", "bot-chat", "bot-confirm", "bot-group")
    const val CHANNEL_TASKS = NotificationActionPolicy.CHANNEL_TASKS
    const val CHANNEL_INTERACTIONS = NotificationActionPolicy.CHANNEL_INTERACTIONS
    const val CHANNEL_CONNECTION = NotificationActionPolicy.CHANNEL_CONNECTION
    const val CHANNEL_BOT_MESSAGES = NotificationActionPolicy.CHANNEL_BOT_MESSAGES
    const val CHANNEL_CONTROL = "cetus-phone-control"
    @Volatile private var instance: CetusNotifications? = null
    fun get(context: Context): CetusNotifications = instance ?: synchronized(this) {
      instance ?: CetusNotifications(context.applicationContext).also { instance = it }
    }
  }
}

/** Not exported; immutable, random-capability PendingIntents are the only external entry. */
class CetusNotificationActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != "${context.packageName}.NOTIFICATION_ACTION") return
    val token = intent.getStringExtra("cetusNotificationToken") ?: return
    if (intent.data?.scheme != "dshmobile" || intent.data?.host != "notification-action" || intent.data?.lastPathSegment != token) return
    runCatching {
      val notifications = CetusNotifications.get(context)
      if (!notifications.receiveControlStop(token)) notifications.receive(token)
    } // Corrupt state/identity or failed durable commit must fail closed, never dispatch a JS action.
  }
}
