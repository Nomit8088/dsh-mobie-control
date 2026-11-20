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
  private var state: JSONObject = runCatching { file.openRead().use { JSONObject(it.bufferedReader().readText()) } }.getOrElse { JSONObject() }
  private val listeners = CopyOnWriteArrayList<(Map<String, Any?>) -> Unit>()
  private val manager get() = context.getSystemService(NotificationManager::class.java)
  private val identity by lazy { DeviceIdentityStore(context) }
  private val platformInbox by lazy { PlatformNotificationInbox.get(context) }

  fun addListener(listener: (Map<String, Any?>) -> Unit) { listeners.add(listener) }
  fun removeListener(listener: (Map<String, Any?>) -> Unit) { listeners.remove(listener) }

  @Synchronized fun createChannels() {
    // Finish any retirement a crash left half-done BEFORE anything can show a notification or
    // start business. Recovery only drops still-visible notifications already retired in the
    // durable inbox and clears their records; the durable retired marker itself was written by
    // markRetired(), so this is never the step that revokes a scope.
    runCatching {
      recoverSessionCleanup()
      platformInbox.recoverPendingRetirements { ids ->
        ids.forEach { id ->
          manager.cancel("cetus:$id", 1)
          invalidateRecords(id)
        }
        persist()
      }
    }
    if (Build.VERSION.SDK_INT < 26) return
    listOf(
      Triple(CHANNEL_TASKS, "会话结果", NotificationManager.IMPORTANCE_DEFAULT),
      Triple(CHANNEL_INTERACTIONS, "审批、提问与手机授权", NotificationManager.IMPORTANCE_HIGH),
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
    val channels = listOf(CHANNEL_TASKS, CHANNEL_INTERACTIONS, CHANNEL_CONNECTION, CHANNEL_CONTROL).associateWith { channelEnabled(it) }
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val restricted = Build.VERSION.SDK_INT >= 28 && (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isBackgroundRestricted
    return mapOf("granted" to enabled, "notificationsEnabled" to enabled, "canAskAgain" to canAskAgain, "backgroundRunning" to CetusBackgroundService.running,
      "channels" to channels, "backgroundRestricted" to restricted, "batteryOptimizationIgnored" to power.isIgnoringBatteryOptimizations(context.packageName))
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
    val channel = if (kind in setOf("approval", "question", "authorization", "device-authorization", "control-authorization", "control")) CHANNEL_INTERACTIONS
      else if (kind in setOf("connection", "offline")) CHANNEL_CONNECTION else CHANNEL_TASKS
    if (!channelEnabled(channel)) throw IllegalStateException("Notifications or this notification channel are disabled")
    // Fail closed on untrusted durable platform state, and never mint a capability on a
    // configured install that has no bound scope or a binding from a previous boot.
    //
    // C-09: the scope + fence MUST come from the accepted producer, carried on the payload
    // (`scope`/`fence`). The native layer NEVER fills them in from its own current environment,
    // so a stale/old task cannot be re-attributed to whatever account is active right now.
    val inputScope = PlatformNotificationInbox.scopeFromJson(mapToJson(raw["scope"]))
    val inputFence = PlatformNotificationInbox.fenceFromJson(mapToJson(raw["fence"]))
    val activeBound = platformInbox.activeScope()
    val activeBoundFence = if (activeBound != null) platformInbox.activeFence() else null
    val inputMatchesActive = inputScope != null && activeBound != null && inputFence == activeBoundFence &&
      PlatformNotificationActionPolicy.scopeMatches(activeBound, inputScope)
    val showGate = PlatformHeadlessFence.decideShow(
      marker = gateMarker(platformInbox.profileMarker()),
      hasActiveScope = activeBound != null,
      hasActiveFence = activeBoundFence != null,
      bindingFresh = activeBound != null && platformInbox.isActiveBindingFresh(),
      inputHasScope = inputScope != null && inputFence != null,
      inputMatchesActive = inputMatchesActive,
    )
    if (showGate.fenced) throw IllegalStateException("Notification refused: ${showGate.reason}")
    val payload = JSONObject()
    for (key in listOf("id", "hostId", "bindingId", "kind")) payload.put(key, text(raw, key, if (key == "id") 256 else 128, blank = kind == "control" && key in setOf("hostId", "bindingId")))
    val hostId = payload.getString("hostId"); val bindingId = payload.getString("bindingId")
    require((hostId.isEmpty() && bindingId.isEmpty() && kind == "control") || (hostId.isNotBlank() && bindingId.isNotBlank())) { "Host and binding identity must both be present or both absent for local control" }
    if (inputScope != null && inputFence != null) {
      // Carry the producer-supplied scope + transient generation inside every token record so
      // action invocation can re-verify them against the still-current active scope. Record the
      // REAL device boot so a token minted before a reboot is dropped even if JS never started.
      payload.put("scope", PlatformNotificationInbox.scopeToJson(inputScope))
      payload.put("fence", PlatformNotificationInbox.fenceToJson(inputFence))
      payload.put("bootSignature", platformInbox.currentBootSignature())
      (raw["accessRevision"] as? Number)?.let {
        val accessRevision = it.toLong()
        require(accessRevision in 0..9_007_199_254_740_991L && it.toDouble() == accessRevision.toDouble()) { "Invalid access revision" }
        payload.put("accessRevision", accessRevision)
      }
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
    invalidateRecords(id)
    val conceal = raw["conceal"] == true
    val title = if (conceal) "Cetus" else text(raw, "title", 512)
    val body = if (conceal) "有一条新通知，打开应用查看" else text(raw, "body", 2048, true)
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(title).setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(NotificationCompat.Builder(context, channel).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Cetus").setContentText("有一条新通知").build())
      .setAutoCancel(true).setOnlyAlertOnce(true)
      .setContentIntent(pending(payload, "open", expiresAt, activity = true))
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
      builder.addAction(NotificationCompat.Action.Builder(0, label, pending(payload, actionId, expiresAt, activity = false))
        .setAuthenticationRequired(true).build())
    }
    if (inputScope != null && inputFence != null) {
      val recorded = platformInbox.record(inputScope, inputFence, id, kind, actionIds, System.currentTimeMillis(), expiresAt, sessionId)
      if (!recorded) {
        invalidateRecords(id)
        persist()
        throw IllegalStateException("Platform scope is retired; notification dropped")
      }
    }
    persist()
    manager.notify("cetus:$id", 1, builder.build())
  }

  @Synchronized fun cancel(id: String) {
    invalidateRecords(id)
    persist()
    manager.cancel("cetus:$id", 1)
  }

  private fun records(): JSONObject = state.optJSONObject("records") ?: JSONObject().also { state.put("records", it) }
  private fun inbox(): JSONArray = state.optJSONArray("inbox") ?: JSONArray().also { state.put("inbox", it) }
  private fun invalidateRecords(id: String) {
    val records = records()
    records.keys().asSequence().toList().filter { records.optJSONObject(it)?.optString("id") == id }.forEach { records.remove(it) }
  }

  private fun pending(payload: JSONObject, actionId: String, expiresAt: Long, activity: Boolean): PendingIntent {
    val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val token = Base64Url.encode(bytes)
    val record = JSONObject(payload.toString()).put("token", token).put("actionId", actionId)
      .put("expiresAt", expiresAt).put("deviceId", identity.getIdentity()?.deviceId ?: "")
    val records = records()
    val stale = records.keys().asSequence().toList().filter { (records.optJSONObject(it)?.optLong("expiresAt", 0) ?: 0) <= System.currentTimeMillis() }
    stale.forEach { records.remove(it) }
    require(records.length() < 1024) { "Too many active notifications" }
    records.put(token, record)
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
    receive(token, content = true)
    intent.removeExtra("cetusNotificationToken")
  }

  @Synchronized fun receive(token: String, content: Boolean = false) {
    val record = records().optJSONObject(token) ?: return
    if (!NotificationActionPolicy.valid(record.optString("token"), token, record.optLong("expiresAt"), System.currentTimeMillis())) return
    if (record.optString("deviceId") != (identity.getIdentity()?.deviceId ?: "")) return
    val actionId = record.optString("actionId")
    if (content != (actionId == "open")) return
    // When a platform scope is bound, a stale / mismatched action must be dropped
    // before anything runs: no wake of current-account business, no credentials, no
    // stale action. Even with NO active scope, a configured install must fail closed
    // and a token from a previous boot must be dropped. Only legacy (never-configured)
    // installs keep their token-only behaviour.
    val activeScope = platformInbox.activeScope()
    val activeFence = if (activeScope != null) platformInbox.activeFence() else null
    val recordScope = PlatformNotificationInbox.scopeFromJson(record.optJSONObject("scope"))
    val recordFence = PlatformNotificationInbox.fenceFromJson(record.optJSONObject("fence"))
    val sessionRetired = recordScope != null && recordFence != null &&
      platformInbox.isSessionRetired(recordScope, recordFence, record.optString("sessionId").takeIf { it.isNotEmpty() })
    val policyAllows = !sessionRetired && activeScope != null && activeFence != null && recordScope != null && recordFence != null &&
      platformInbox.mayExecute(activeScope, activeFence, recordScope, recordFence, record.optLong("expiresAt"), System.currentTimeMillis()) is PlatformNotificationActionPolicy.Decision.Allow
    val recordBoot = record.optString("bootSignature", "")
    val receiveGate = PlatformHeadlessFence.decideReceive(
      marker = gateMarker(platformInbox.profileMarker()),
      hasActiveScope = activeScope != null,
      hasActiveFence = activeFence != null,
      bindingFresh = activeScope != null && platformInbox.isActiveBindingFresh(),
      recordHasScope = recordScope != null && recordFence != null,
      recordBootMatchesCurrent = recordBoot.isEmpty() || recordBoot == platformInbox.currentBootSignature(),
      policyAllows = policyAllows,
      sessionRetired = sessionRetired,
    )
    if (receiveGate.fenced) return
    val locked = (context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
    if (!NotificationActionPolicy.isQuickActionAllowed(actionId, locked)) {
      Toast.makeText(context, "请解锁手机后再处理授权或提问", Toast.LENGTH_SHORT).show()
      return
    }
    // Consume all sibling choices atomically with appending the action, so allow/deny cannot both win.
    invalidateRecords(record.getString("id"))
    val action = JSONObject(record.toString()).removeSecrets()
      .put("eventId", UUID.randomUUID().toString()).put("createdAt", System.currentTimeMillis())
    inbox().put(action)
    persist()
    manager.cancel("cetus:${record.getString("id")}", 1)
    emit(action.toMap())
  }

  @Synchronized fun drain(): List<Map<String, Any?>> {
    val marker = gateMarker(platformInbox.profileMarker())
    val activeScope = platformInbox.activeScope()
    val activeFence = platformInbox.activeFence()
    val fresh = platformInbox.isActiveBindingFresh()
    val currentBoot = platformInbox.currentBootSignature()
    val survivors = JSONArray()
    var dropped = false
    for (i in 0 until inbox().length()) {
      val action = inbox().optJSONObject(i) ?: continue
      if (shouldFeedDrained(action, marker, activeScope, activeFence, fresh, currentBoot)) survivors.put(action) else dropped = true
    }
    // Do not keep feeding dropped actions forever: if the scope changed (logout/switch)
    // or a reboot invalidated the token, purge them so a later drain cannot replay them.
    if (dropped) { state.put("inbox", survivors); persist() }
    return (0 until survivors.length()).mapNotNull { survivors.optJSONObject(it)?.toMap() }
  }

  /**
   * Whether a queued action may still be handed to the JS runtime after the durable
   * scope may have changed. Delegates the security decision to the pure
   * [PlatformHeadlessFence.decideFeedDrained] so it is unit-tested without Android.
   */
  private fun shouldFeedDrained(
    action: JSONObject,
    marker: PlatformHeadlessFence.NotificationGateMarker,
    activeScope: PlatformNotificationActionPolicy.Scope?,
    activeFence: PlatformNotificationActionPolicy.Fence?,
    fresh: Boolean,
    currentBoot: String,
  ): Boolean {
    val kind = action.optString("kind")
    // Global lifecycle events (stop background / stop phone control) carry no account
    // scope and are always safe to deliver.
    val lifecycle = kind == "background-stopped" || kind == "control-stopped"
    val actionScope = PlatformNotificationInbox.scopeFromJson(action.optJSONObject("scope"))
    val actionFence = PlatformNotificationInbox.fenceFromJson(action.optJSONObject("fence"))
    val actionBoot = action.optString("bootSignature", "")
    val actionBootMatches = actionBoot.isEmpty() || actionBoot == currentBoot
    val sessionRetired = actionScope != null && actionFence != null &&
      platformInbox.isSessionRetired(actionScope, actionFence, action.optString("sessionId").takeIf { it.isNotEmpty() })
    val expiresAt = if (action.has("expiresAt")) action.optLong("expiresAt") else null
    val policyAllows = !sessionRetired && activeScope != null && activeFence != null && actionScope != null && actionFence != null &&
      platformInbox.mayExecute(activeScope, activeFence, actionScope, actionFence, expiresAt, System.currentTimeMillis()) is PlatformNotificationActionPolicy.Decision.Allow
    val gate = PlatformHeadlessFence.decideFeedDrained(
      marker = marker,
      lifecycle = lifecycle,
      hasActiveScope = activeScope != null,
      hasActiveFence = activeFence != null,
      bindingFresh = fresh,
      actionHasScope = actionScope != null && actionFence != null,
      actionBootMatchesCurrent = actionBootMatches,
      policyAllows = policyAllows,
      sessionRetired = sessionRetired,
    )
    return !gate.fenced
  }

  private fun gateMarker(marker: PlatformNotificationInbox.ProfileMarker): PlatformHeadlessFence.NotificationGateMarker = when (marker) {
    PlatformNotificationInbox.ProfileMarker.UNCONFIGURED -> PlatformHeadlessFence.NotificationGateMarker.UNCONFIGURED
    PlatformNotificationInbox.ProfileMarker.CONFIGURED -> PlatformHeadlessFence.NotificationGateMarker.CONFIGURED
    PlatformNotificationInbox.ProfileMarker.UNREADABLE -> PlatformHeadlessFence.NotificationGateMarker.UNREADABLE
    PlatformNotificationInbox.ProfileMarker.FUTURE -> PlatformHeadlessFence.NotificationGateMarker.FUTURE
  }

  @Synchronized fun ack(ids: List<String>) {
    val accepted = ids.toSet()
    val next = JSONArray()
    for (i in 0 until inbox().length()) inbox().optJSONObject(i)?.let { if (it.optString("eventId") !in accepted) next.put(it) }
    state.put("inbox", next); persist()
  }

  @Synchronized fun backgroundStopped() {
    val action = JSONObject(mapOf("eventId" to UUID.randomUUID().toString(), "id" to "background-runtime", "hostId" to "", "bindingId" to "",
      "kind" to "background-stopped", "actionId" to "stopped", "createdAt" to System.currentTimeMillis()))
    inbox().put(action); persist(); emit(action.toMap())
  }

  @Synchronized fun controlStopped(taskId: String, sourceId: String) {
    val action = JSONObject(mapOf("eventId" to UUID.randomUUID().toString(), "id" to "control:$taskId", "hostId" to "", "bindingId" to "",
      "kind" to "control-stopped", "actionId" to "stop", "taskId" to taskId, "sourceId" to sourceId, "createdAt" to System.currentTimeMillis()))
    inbox().put(action); persist(); emit(action.toMap())
  }

  fun showControl(taskId: String, sourceId: String, mode: String) {
    createChannels()
    if (!channelEnabled(CHANNEL_CONTROL)) return // The mandatory accessibility banner remains visible.
    val payload = JSONObject(mapOf("id" to "control:$taskId", "hostId" to "", "bindingId" to "", "kind" to "control-stop", "taskId" to taskId, "sourceId" to sourceId))
    synchronized(this) {
      invalidateRecords("control:$taskId")
      val stop = pending(payload, "stop", System.currentTimeMillis() + 86_400_000L, false)
      persist()
      val notification = NotificationCompat.Builder(context, CHANNEL_CONTROL).setSmallIcon(android.R.drawable.ic_menu_view)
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
    if (record.optString("deviceId") != (identity.getIdentity()?.deviceId ?: "")) return true
    val task = record.getString("taskId"); val source = record.getString("sourceId")
    DeviceControlRuntime.existing()?.stopTask(task) // Native authority is revoked before emitting anything to JS.
    cancel("control:$task")
    controlStopped(task, source)
    return true
  }

  private fun emit(action: Map<String, Any?>) { listeners.forEach { listener -> runCatching { listener(action) } } }
  private fun persist() {
    val stream = file.startWrite()
    try { stream.write(state.toString().toByteArray(Charsets.UTF_8)); file.finishWrite(stream) }
    catch (error: Throwable) {
      file.failWrite(stream)
      state = runCatching { file.openRead().use { JSONObject(it.bufferedReader().readText()) } }.getOrElse { JSONObject() }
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
  // Strip only the secret capability material. Scope/fence/bootSignature are NOT
  // secrets and MUST be retained on the queued action so that drain() can re-verify it
  // against the current scope after a late delivery (logout/switch/reboot) and refuse
  // to feed a stale action to the JS runtime.
  private fun JSONObject.removeSecrets(): JSONObject { remove("token"); remove("deviceId"); return this }
  private fun JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { key -> serializable(opt(key)) }
  private fun serializable(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { serializable(value.opt(it)) }
    is JSONArray -> (0 until value.length()).map { serializable(value.opt(it)) }
    else -> value
  }

  // ---- platform scope lifecycle (native entrypoints for the Expo module / headless) ----

  /** Bind the durable active platform scope + runtime fence (called on login/lease publish). */
  @Synchronized fun bindPlatformScope(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean =
    platformInbox.setActiveScope(scope, fence)

  /** Clear the active platform scope binding without retiring it. */
  @Synchronized fun clearPlatformScope(): Boolean = platformInbox.clearActiveScope()

  @Synchronized fun unbindPlatformScope(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean {
    if (!platformInbox.clearBinding(scope, fence)) return false
    val visibleIds = mutableSetOf<String>()
    for (token in records().keys().asSequence().toList()) {
      val record = records().optJSONObject(token) ?: continue
      if (matchesBinding(record, scope, fence)) visibleIds.add(record.getString("id"))
    }
    visibleIds.forEach { id ->
      manager.cancel("cetus:$id", 1)
      invalidateRecords(id)
    }
    purgeQueued { matchesBinding(it, scope, fence) }
    persist()
    return true
  }

  @Synchronized fun retirePlatformSession(scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence, sessionId: String): Boolean {
    require(sessionId.length in 1..256) { "Invalid sessionId" }
    fun matches(entry: JSONObject): Boolean = PlatformNotificationActionPolicy.matchesSession(
      scope, fence, sessionId,
      PlatformNotificationInbox.scopeFromJson(entry.optJSONObject("scope")),
      PlatformNotificationInbox.fenceFromJson(entry.optJSONObject("fence")),
      entry.optString("sessionId").takeIf { it.isNotEmpty() },
    )
    val visibleIds = records().keys().asSequence().mapNotNull { token ->
      records().optJSONObject(token)?.takeIf(::matches)?.optString("id")
    }.toSet()
    if (!platformInbox.markSessionRetired(scope, fence, sessionId, visibleIds)) return false
    purgeQueued(::matches)
    recoverSessionCleanup()
    persist()
    return true
  }

  private fun recoverSessionCleanup() = platformInbox.recoverSessionCleanup { id ->
    manager.cancel("cetus:$id", 1)
    invalidateRecords(id)
    persist()
  }

  private fun matchesBinding(entry: JSONObject, scope: PlatformNotificationActionPolicy.Scope, fence: PlatformNotificationActionPolicy.Fence): Boolean =
    PlatformNotificationInbox.scopeFromJson(entry.optJSONObject("scope")) == scope &&
      PlatformNotificationInbox.fenceFromJson(entry.optJSONObject("fence")) == fence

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
  @Synchronized fun retirePlatformScope(scope: PlatformNotificationActionPolicy.Scope, categories: List<String>): PlatformNotificationInbox.RetirementOutcome =
    platformInbox.retire(scope, categories) { ids ->
      ids.forEach { recordId ->
        runCatching { manager.cancel("cetus:$recordId", 1) }
        invalidateRecords(recordId)
      }
      runCatching { persist() }
    }

  /** Headless / cold-start fence decision using the durable binding and retired markers. */
  fun headlessDecision(
    origin: PlatformHeadlessFence.Origin,
    incomingScope: PlatformNotificationActionPolicy.Scope?,
    incomingFence: PlatformNotificationActionPolicy.Fence?,
    bootId: String,
    credentialsAvailable: Boolean = true,
    deviceLocked: Boolean = false,
    actionRequiresUserPresence: Boolean = false,
  ): PlatformHeadlessFence.Decision = PlatformHeadlessFence.decideWithInbox(
    platformInbox,
    PlatformHeadlessFence.Input(
      origin = origin,
      incomingScope = incomingScope,
      incomingFence = incomingFence,
      activeScope = platformInbox.activeScope(),
      activeFence = platformInbox.activeFence(),
      retiredScopeKeys = platformInbox.retiredScopeKeys(),
      bootId = bootId,
      credentialsAvailable = credentialsAvailable,
      deviceLocked = deviceLocked,
      actionRequiresUserPresence = actionRequiresUserPresence,
    ),
  )

  companion object {
    const val CHANNEL_TASKS = "cetus-session-results"
    const val CHANNEL_INTERACTIONS = "cetus-interactions"
    const val CHANNEL_CONNECTION = "cetus-background-connection"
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
