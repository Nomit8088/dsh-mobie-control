package dev.dshmobile.nativemod

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/** The process-wide fence and ledger shared by the FCM service and online notifications. */
internal class CetusPushNotifications private constructor(private val context: Context) {
  private val store = CetusPushStore(context)
  private val loginStore = PlatformSecureStore.get(context)
  private val retirementIndex by lazy {
    @Suppress("DEPRECATION")
    context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      .metaData?.getString(InstallInspection.RETIREMENT_INDEX)
  }
  private val identity = DeviceIdentityStore(context)
  private val manager = context.getSystemService(NotificationManager::class.java)
  private val listeners = CopyOnWriteArrayList<(String, Map<String, Any?>?) -> Unit>()
  private var state = runCatching(store::read).getOrNull()
  private var scopeEpoch = 0L
  private var token: String? = null
  private var tokenRequestFailed = false
  private var tokenDeletionInFlight = false
  @Volatile private var appForeground = false

  fun addListener(listener: (String, Map<String, Any?>?) -> Unit) { listeners.add(listener) }
  fun removeListener(listener: (String, Map<String, Any?>?) -> Unit) { listeners.remove(listener) }
  fun setAppForeground(foreground: Boolean) { appForeground = foreground }

  @Synchronized fun snapshot(): Map<String, Any?> {
    val current = state
    val scope = current?.let(::currentScope)
    val provider = CetusPushProvider.status(context)
    val status = when {
      current == null -> "storageUnavailable"
      provider != "available" -> provider
      token != null && scope != null -> "ready"
      tokenRequestFailed -> "tokenUnavailable"
      else -> "tokenPending"
    }
    return mapOf("status" to status,
      "taskPush" to true,
      "milestoneStatus" to if (provider == "available") notificationStatus(MILESTONE_CHANNEL) else "unsupported",
      "notificationStatus" to if (provider == "unsupported" || provider == "notConfigured") "unsupported" else notificationStatus(),
      "backgroundRestricted" to (Build.VERSION.SDK_INT >= 28 && context.getSystemService(ActivityManager::class.java).isBackgroundRestricted),
      "scopeKey" to scope?.scopeKey, "token" to token?.takeIf { status == "ready" },
      "tokenVersion" to current?.tokenVersion?.takeIf { scope != null && provider == "available" },
      "generationFloor" to (current?.generationFloor ?: 0L),
      "preparedChannelGeneration" to current?.preparedGeneration?.takeIf { scope != null && provider == "available" },
      "activeChannelGeneration" to current?.activeGeneration?.takeIf { scope != null && provider == "available" },
      "preferences" to if (scope == null) emptyList() else current.preferences.entries
        .filter { (targetId, _) -> CetusPushPolicy.hostId.matches(targetId) }
        .map { (hostId, preference) ->
          mapOf("hostId" to hostId, "revision" to preference.revision, "kinds" to preference.kinds.toList(),
            "synced" to (preference.subscriptions != null))
        },
      "botPreferences" to if (scope == null) emptyList() else current.preferences.entries.mapNotNull { (targetId, preference) ->
        val pair = CetusPushPolicy.parseBotTargetKey(targetId) ?: return@mapNotNull null
        mapOf("nodeId" to pair.first, "botId" to pair.second, "revision" to preference.revision,
          "kinds" to preference.kinds.toList(), "synced" to (preference.subscriptions != null))
      },
      "groupPreferences" to if (scope == null) emptyList() else current.preferences.entries.mapNotNull { (targetId, preference) ->
        val triple = CetusPushPolicy.parseGroupTargetKey(targetId) ?: return@mapNotNull null
        mapOf("nodeId" to triple.first, "groupId" to triple.second, "shared" to triple.third,
          "revision" to preference.revision, "kinds" to preference.kinds.toList(),
          "synced" to (preference.subscriptions != null))
      })
  }

  @Synchronized fun setScope(scope: CetusPushScope?): Boolean {
    val current = state ?: return false
    if (scope == null) {
      if (!loginStore.managedActive()) return false
      if (current.scope == null) return true
      scopeEpoch++
      token = null
      tokenRequestFailed = false
      CetusPushProvider.stopAutoInit(context)
      return commit(retiredScope(current))
    }
    val clock = CetusPushClock.read(context)
    if (!matchesLogin(scope, clock.wall)) return false
    if (scope == current.scope && current.clock?.now(context) != null) return true
    if (current.scope?.loginSessionId == scope.loginSessionId && current.scope.registrationId == scope.registrationId &&
      current.scope.registrationEpoch > scope.registrationEpoch) return false
    require(current.scope?.scopeKey != scope.scopeKey || scope == current.scope) { "Push scope key does not match the current identity" }
    val next = if (scope == current.scope) current.copy(clock = clock) else retiredScope(current).copy(scope = scope, clock = clock)
    scopeEpoch++
    token = null
    tokenRequestFailed = false
    return commit(next)
  }

  private fun retiredScope(current: CetusPushState) = CetusPushState(tokenVersion = current.tokenVersion,
    rejectedTokenVersion = current.rejectedTokenVersion, generationFloor = current.generationFloor)

  @Synchronized fun pauseForAccessSwitch() {
    scopeEpoch++
    token = null
    val current = checkNotNull(state)
    if (current.opens.isNotEmpty()) check(commit(current.copy(opens = emptyMap()), signal = false))
  }

  @Synchronized fun requestToken(complete: (Map<String, Any?>) -> Unit) = requestToken(complete, repairRejected = true)

  private fun requestToken(complete: (Map<String, Any?>) -> Unit, repairRejected: Boolean) {
    val beforeRequest = state
    val scope = beforeRequest?.let(::currentScope)
    if (beforeRequest == null || scope == null || tokenDeletionInFlight || CetusPushProvider.status(context) != "available") {
      complete(snapshot())
      return
    }
    val rejected = beforeRequest.rejectedTokenVersion
    if (repairRejected && rejected != null && rejected == beforeRequest.tokenVersion) {
      refreshToken(scope.scopeKey, rejected, complete)
      return
    }
    val ticket = scopeEpoch to beforeRequest.tokenVersion
    CetusPushProvider.requestToken(context) { value ->
      synchronized(this) {
        val current = state
        if (current != null && !tokenDeletionInFlight && ticket.first == scopeEpoch && currentScope(current) != null &&
          (ticket.second == current.tokenVersion || value != null && CetusPushPolicy.digest(value) == current.tokenVersion)) {
          if (value != null && CetusPushPolicy.token.matches(value)) acceptToken(current, value)
          else { tokenRequestFailed = true; emit(STATE_CHANGED) }
        }
        complete(tokenSnapshot(ticket.first))
      }
    }
  }

  private fun tokenSnapshot(expectedEpoch: Long): Map<String, Any?> =
    if (scopeEpoch == expectedEpoch) snapshot() else snapshot() + mapOf("scopeKey" to null, "token" to null,
      "tokenVersion" to null, "preparedChannelGeneration" to null, "activeChannelGeneration" to null,
      "preferences" to emptyList<Any>(), "botPreferences" to emptyList<Any>(), "groupPreferences" to emptyList<Any>())

  @Synchronized fun refreshToken(scopeKey: String, tokenVersion: String, complete: (Map<String, Any?>) -> Unit) {
    val current = state
    if (current == null || tokenDeletionInFlight || currentScope(current)?.scopeKey != scopeKey ||
      current.tokenVersion != tokenVersion || CetusPushProvider.status(context) != "available") {
      complete(snapshot())
      return
    }
    val epoch = ++scopeEpoch
    tokenDeletionInFlight = true
    token = null
    tokenRequestFailed = false
    if (!commit(current.discardChannel().copy(rejectedTokenVersion = tokenVersion))) {
      tokenDeletionInFlight = false
      complete(snapshot())
      return
    }
    CetusPushProvider.deleteToken(context) { deleted ->
      synchronized(this) {
        tokenDeletionInFlight = false
        val afterDelete = state
        if (afterDelete == null || scopeEpoch != epoch || currentScope(afterDelete)?.scopeKey != scopeKey ||
          afterDelete.tokenVersion != tokenVersion) {
          // A logout or new registration invalidated this refresh. Wake the current scope to resync.
          emit(STATE_CHANGED)
          complete(tokenSnapshot(epoch))
        } else if (deleted) requestToken(complete, repairRejected = false)
        else {
          tokenRequestFailed = true
          emit(STATE_CHANGED)
          complete(snapshot())
        }
      }
    }
  }

  @Synchronized fun tokenRotated(value: String) {
    val current = state ?: return
    if (!tokenDeletionInFlight && currentScope(current) != null && CetusPushPolicy.token.matches(value)) acceptToken(current, value)
  }

  private fun acceptToken(current: CetusPushState, value: String) {
    val version = CetusPushPolicy.digest(value)
    if (version == current.rejectedTokenVersion) {
      tokenRequestFailed = true
      emit(STATE_CHANGED)
      return
    }
    val changed = token != value || tokenRequestFailed
    tokenRequestFailed = false
    token = value
    if (current.tokenVersion != version) commit(current.discardChannel().copy(tokenVersion = version))
    else if (changed) emit(STATE_CHANGED)
  }

  @Synchronized fun prepareChannel(scopeKey: String, tokenVersion: String, generation: Long): Boolean {
    val current = state ?: return false
    if (currentScope(current)?.scopeKey != scopeKey || tokenVersion != current.tokenVersion || token == null ||
      CetusPushProvider.status(context) != "available") return false
    if (generation == current.preparedGeneration || generation == current.activeGeneration) return true
    if (generation <= current.generationFloor) return false
    return commit(current.discardChannel().copy(generationFloor = generation, preparedGeneration = generation))
  }

  @Synchronized fun bindChannel(scopeKey: String, tokenVersion: String, generation: Long): Boolean {
    val current = state ?: return false
    if (currentScope(current)?.scopeKey != scopeKey || tokenVersion != current.tokenVersion ||
      CetusPushProvider.status(context) != "available") return false
    if (generation == current.activeGeneration) return true
    if (generation != current.preparedGeneration) return false
    return commit(current.copy(preparedGeneration = null, activeGeneration = generation))
  }

  @Synchronized fun retireChannel(scopeKey: String, generation: Long): Boolean {
    val current = state ?: return false
    if (current.scope?.scopeKey != scopeKey || current.generationFloor != generation) return false
    if (current.activeGeneration == null && current.preparedGeneration == null) return true
    return commit(current.discardChannel())
  }

  @Synchronized fun setPreferenceIntent(scopeKey: String, hostId: String, revision: Long, kinds: Set<String>): Boolean {
    val current = state ?: return false
    if (current.scope?.scopeKey != scopeKey) return false
    val previous = current.preferences[hostId]
    if (revision == previous?.revision) return kinds == previous.kinds
    if (previous != null && revision < previous.revision || previous == null && current.preferences.size >= CetusPushStore.MAX_HOSTS) return false
    val next = CetusPushPolicy.Preference(revision, kinds)
    return commit(current.copy(preferences = current.preferences + (hostId to next), opens = current.opens.filterValues { it.hostId != hostId }))
  }

  @Synchronized fun applyPreference(scopeKey: String, generation: Long, hostId: String, revision: Long, subscriptions: Map<String, String>): Boolean {
    val current = state ?: return false
    if (currentScope(current)?.scopeKey != scopeKey || current.activeGeneration != generation) return false
    val previous = current.preferences[hostId] ?: return false
    val next = previous.apply(
      revision,
      subscriptions,
      isBot = CetusPushPolicy.isBotTarget(hostId),
      isGroup = CetusPushPolicy.isGroupTarget(hostId),
    ) ?: return false
    if (next == previous) return true
    if (current.preferences.any { (host, pref) -> host != hostId && pref.subscriptions?.values?.any(subscriptions.values::contains) == true }) return false
    return commit(current.copy(preferences = current.preferences + (hostId to next)))
  }

  @Synchronized fun setDisplayPreferences(scopeKey: String, privacyMode: String, targetLabels: Map<String, String>,
    rules: CetusPushPolicy.DeliveryRules? = null): Boolean {
    val current = state ?: return false
    if (currentScope(current)?.scopeKey != scopeKey) return false
    val cleanMode = if (privacyMode == "hidden" || privacyMode == "source") privacyMode else return false
    val cleanLabels = CetusPushPolicy.sanitizeTargetLabels(targetLabels)
    val next = current.copy(privacyMode = cleanMode, targetLabels = cleanLabels, deliveryRules = rules ?: current.deliveryRules)
    return next == current || commit(next, signal = false)
  }

  @Synchronized fun setGroupPreferenceIntent(scopeKey: String, nodeId: String, groupId: String, shared: Boolean, revision: Long, kinds: Set<String>): Boolean {
    val targetId = CetusPushPolicy.groupTargetKey(nodeId, groupId, shared)
    if (!CetusPushPolicy.allowedKindsForTarget(targetId).containsAll(kinds)) return false
    return setPreferenceIntent(scopeKey, targetId, revision, kinds)
  }

  @Synchronized fun applyGroupPreference(scopeKey: String, generation: Long, nodeId: String, groupId: String, shared: Boolean, revision: Long, subscriptions: Map<String, String>): Boolean {
    val targetId = CetusPushPolicy.groupTargetKey(nodeId, groupId, shared)
    return applyPreference(scopeKey, generation, targetId, revision, subscriptions)
  }

  @Synchronized fun retireGroupEvent(scopeKey: String, nodeId: String, groupId: String, shared: Boolean, eventId: String): Boolean {
    val targetId = CetusPushPolicy.groupTargetKey(nodeId, groupId, shared)
    return retireEvent(scopeKey, targetId, eventId)
  }

  @Synchronized fun claimOnlineEvent(scopeKey: String, targetKey: String, eventId: String): Boolean {
    val current = state ?: return false
    val (scope, now) = checkedScope(current) ?: return false
    if (scope.scopeKey != scopeKey) return false
    if (!CetusPushPolicy.isValidTarget(targetKey) || !CetusPushPolicy.isValidEventIdForTarget(targetKey, eventId)) return false
    val key = CetusPushPolicy.dedupKey(scopeKey, targetKey, eventId)
    val seen = CetusPushPolicy.claim(current.seen, key, now) ?: return false
    return commit(current.copy(seen = seen), signal = false)
  }

  @Synchronized fun setBotPreferenceIntent(scopeKey: String, nodeId: String, botId: String, revision: Long, kinds: Set<String>): Boolean {
    val targetId = CetusPushPolicy.botTargetKey(nodeId, botId)
    return setPreferenceIntent(scopeKey, targetId, revision, kinds)
  }

  @Synchronized fun applyBotPreference(scopeKey: String, generation: Long, nodeId: String, botId: String, revision: Long, subscriptions: Map<String, String>): Boolean {
    val targetId = CetusPushPolicy.botTargetKey(nodeId, botId)
    return applyPreference(scopeKey, generation, targetId, revision, subscriptions)
  }

  @Synchronized fun retireBotEvent(scopeKey: String, nodeId: String, botId: String, eventId: String): Boolean {
    val targetId = CetusPushPolicy.botTargetKey(nodeId, botId)
    return retireEvent(scopeKey, targetId, eventId)
  }

  @Synchronized fun receive(data: Map<String, String>) {
    val current = state ?: return
    val envelope = CetusPushPolicy.envelope(data) ?: return
    val (scope, now) = checkedScope(current) ?: return
    val hostId = CetusPushPolicy.eligibleHost(envelope, now, scope.absoluteExpiresAt, current.activeGeneration, current.preferences) ?: return
    val kind = current.preferences[hostId]?.kindFor(envelope.subscriptionId) ?: return
    val silent = kind == CetusPushPolicy.MILESTONE
    val channel = if (silent) MILESTONE_CHANNEL else CHANNEL_ID
    if (CetusPushProvider.status(context) != "available" || envelope.deliveryId in current.opens) return
    val expiresAt = minOf(envelope.expiresAt, scope.absoluteExpiresAt)
    val key = CetusPushPolicy.dedupKey(scope.scopeKey, hostId, envelope.eventId)
    val seen = CetusPushPolicy.claim(current.seen, key, now) ?: return
    if (appForeground) {
      if (!commit(current.copy(seen = seen), signal = false)) return
      emit(
        FOREGROUND_EVENT,
        mapOf(
          "deliveryId" to envelope.deliveryId,
          "eventId" to envelope.eventId,
          "targetId" to hostId,
          "targetKind" to envelope.targetKind,
          "kind" to kind,
          "expiresAt" to expiresAt,
        ),
      )
      return
    }
    val local = java.util.Calendar.getInstance().apply { timeInMillis = now }
    val minute = local.get(java.util.Calendar.HOUR_OF_DAY) * 60 + local.get(java.util.Calendar.MINUTE)
    if (current.deliveryRules?.suppress(hostId, kind, minute) == true) {
      // Claim before returning so late provider retries cannot ring after quiet hours end.
      commit(current.copy(seen = seen), signal = false)
      return
    }
    if (notificationStatus(channel) != "enabled") return
    val opens = current.opens.filterValues { it.expiresAt > now }
    if (opens.size >= CetusPushStore.MAX_OPENS) return
    val open = CetusPushOpen(UUID.randomUUID().toString(), hostId, envelope.subscriptionId, key, expiresAt)
    val click = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    click.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    click.data = Uri.Builder().scheme("dshmobile").authority(OPEN_AUTHORITY).appendPath(open.token).build()
    val intent = PendingIntent.getActivity(context, 0, click, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
    val (unlockedTitle, unlockedText) = CetusPushPolicy.resolveUnlockedNotificationContent(
      current.privacyMode,
      current.targetLabels[hostId],
      kind,
    )
    // Lockscreen public version is permanently redacted regardless of privacyMode.
    val publicVersion = NotificationCompat.Builder(context, channel)
      .setSilent(true)
      .setSmallIcon(R.drawable.ic_cetus_notification)
      .setContentTitle(CetusPushPolicy.LOCKSCREEN_TEXT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .build()
    val notificationBuilder = NotificationCompat.Builder(context, channel)
      .setSilent(silent)
      .setSmallIcon(R.drawable.ic_cetus_notification)
      .setContentTitle(unlockedTitle)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
      .setTimeoutAfter(open.expiresAt - now)
      .setContentIntent(intent)
    if (unlockedText != null) notificationBuilder.setContentText(unlockedText)
    val notification = notificationBuilder.build()
    val next = current.copy(seen = seen, opens = opens + (envelope.deliveryId to open))
    if (!commit(next, signal = false)) { intent.cancel(); return }
    try { manager.notify(tag(envelope.deliveryId), NOTIFICATION_ID, notification) }
    catch (_: Exception) {
      intent.cancel()
      commit(next.copy(seen = next.seen - key, opens = next.opens - envelope.deliveryId), signal = false)
    }
  }

  /** Called only after the online notification's own current binding and permission checks. */
  @Synchronized fun publishOnline(scope: PlatformNotificationActionPolicy.Scope, eventId: String, publish: () -> Unit) {
    require(CetusPushPolicy.eventId.matches(eventId)) { "Invalid notification event identity" }
    val current = state
    val checked = current?.let(::checkedScope)
    if (checked == null || scope.accountId != checked.first.accountId || scope.registrationId != checked.first.registrationId) {
      publish()
      return
    }
    val (owner, now) = checked
    val key = CetusPushPolicy.dedupKey(owner.scopeKey, scope.hostId, eventId)
    val seen = CetusPushPolicy.claim(current.seen, key, now) ?: return
    if (!commit(current.copy(seen = seen), signal = false)) return
    try { publish() }
    catch (error: Exception) {
      state?.let { commit(it.copy(seen = it.seen - key), signal = false) }
      throw error
    }
  }

  @Synchronized fun retireEvent(scopeKey: String, hostId: String, eventId: String): Boolean {
    val current = state ?: return false
    val (scope, now) = checkedScope(current) ?: return false
    if (scope.scopeKey != scopeKey) return false
    val key = CetusPushPolicy.dedupKey(scopeKey, hostId, eventId)
    val opens = current.opens.filterValues { it.eventKey != key }
    // Existing claims and a full ledger both continue to block a concurrent arrival.
    val seen = CetusPushPolicy.claim(current.seen, key, now) ?: current.seen
    if (seen === current.seen && opens.size == current.opens.size) return true
    return commit(current.copy(seen = seen, opens = opens), signal = false)
  }

  @Synchronized fun captureActivityIntent(intent: Intent?) {
    val data = intent?.data ?: return
    if (data.scheme != "dshmobile" || data.authority != OPEN_AUTHORITY || data.pathSegments.size != 1) return
    val current = state ?: return
    val (_, now) = checkedScope(current) ?: return
    val entry = current.opens.entries.singleOrNull { it.value.token == data.lastPathSegment } ?: return
    if (!entry.value.tapped && validOpen(current, entry.value, now) &&
      commit(current.copy(opens = current.opens + (entry.key to entry.value.copy(tapped = true))), signal = false)) {
      emit(OPENED)
    }
  }

  @Synchronized fun drainOpens(): List<Map<String, Any>> {
    val current = state ?: return emptyList()
    val (scope, now) = checkedScope(current) ?: return emptyList()
    return current.opens.mapNotNull { (deliveryId, open) ->
      if (!open.tapped || !validOpen(current, open, now)) null
      else mapOf(
        "deliveryId" to deliveryId,
        "scopeKey" to scope.scopeKey,
        "expiresAt" to open.expiresAt,
        "targetKind" to when {
          CetusPushPolicy.isGroupDelivery(deliveryId) -> "group"
          CetusPushPolicy.isBotDelivery(deliveryId) -> "bot"
          else -> "host"
        },
      )
    }
  }

  @Synchronized fun matchesGroupOpen(
    scopeKey: String,
    deliveryId: String,
    nodeId: String,
    groupId: String,
    shared: Boolean,
    kind: String,
    eventId: String,
  ): Boolean {
    val current = state ?: return false
    val (scope, now) = checkedScope(current) ?: return false
    val open = current.opens[deliveryId] ?: return false
    return scope.scopeKey == scopeKey && open.tapped && validOpen(current, open, now) &&
      CetusPushPolicy.isGroupDelivery(deliveryId) && CetusPushPolicy.groupEventId.matches(eventId) &&
      CetusPushPolicy.parseGroupTargetKey(open.hostId) == Triple(nodeId, groupId, shared) &&
      current.preferences[open.hostId]?.kindFor(open.subscriptionId) == kind &&
      open.eventKey == CetusPushPolicy.dedupKey(scopeKey, open.hostId, eventId)
  }

  @Synchronized fun matchesBotOpen(scopeKey: String, deliveryId: String, nodeId: String, botId: String, kind: String, eventId: String): Boolean {
    val current = state ?: return false
    val (scope, now) = checkedScope(current) ?: return false
    val open = current.opens[deliveryId] ?: return false
    return scope.scopeKey == scopeKey && open.tapped && validOpen(current, open, now) &&
      CetusPushPolicy.isBotDelivery(deliveryId) && CetusPushPolicy.botEventId.matches(eventId) &&
      CetusPushPolicy.parseBotTargetKey(open.hostId) == (nodeId to botId) &&
      current.preferences[open.hostId]?.kindFor(open.subscriptionId) == kind &&
      open.eventKey == CetusPushPolicy.dedupKey(scopeKey, open.hostId, eventId)
  }

  @Synchronized fun ackOpen(deliveryId: String): Boolean {
    val current = state ?: return false
    if (current.opens[deliveryId]?.tapped != true) return false
    return commit(current.copy(opens = current.opens - deliveryId), signal = false)
  }

  private fun validOpen(current: CetusPushState, open: CetusPushOpen, now: Long): Boolean =
    open.expiresAt > now && current.activeGeneration != null &&
      current.preferences[open.hostId]?.subscriptions?.containsValue(open.subscriptionId) == true

  private fun currentScope(current: CetusPushState): CetusPushScope? = checkedScope(current)?.first

  private fun checkedScope(current: CetusPushState): Pair<CetusPushScope, Long>? {
    val scope = current.scope ?: return null
    val now = current.clock?.now(context) ?: return null
    return (scope to now).takeIf { matchesLogin(scope, now) }
  }

  private fun matchesLogin(scope: CetusPushScope, now: Long): Boolean = runCatching {
    val device = identity.getIdentity() ?: return false
    val records = InstallInspection.pushRecords(retirementIndex, loginStore::inspect) ?: return false
    matchesManagedLogin(records, device, scope, now)
  }.getOrDefault(false)

  private fun notificationStatus(channel: String = CHANNEL_ID): String = when {
    Build.VERSION.SDK_INT < 26 -> "unsupported"
    !NotificationManagerCompat.from(context).areNotificationsEnabled() -> "appNotificationsDisabled"
    else -> {
      if (manager.getNotificationChannel(channel) == null) manager.createNotificationChannel(
        if (channel == MILESTONE_CHANNEL) NotificationChannel(channel, "Bot 阶段进展", NotificationManager.IMPORTANCE_LOW).apply {
          setSound(null, null)
          enableVibration(false)
        } else NotificationChannel(channel, "独立推送", NotificationManager.IMPORTANCE_DEFAULT))
      if ((manager.getNotificationChannel(channel)?.importance ?: NotificationManager.IMPORTANCE_NONE) == NotificationManager.IMPORTANCE_NONE)
        "channelDisabled" else "enabled"
    }
  }

  private fun commit(next: CetusPushState, signal: Boolean = true): Boolean {
    val previous = state ?: return false
    val saved = runCatching { store.write(next) }.isSuccess
    state = next.takeIf { saved }
    val cancel = if (saved) previous.opens.keys - next.opens.keys else previous.opens.keys
    cancel.forEach { runCatching { manager.cancel(tag(it), NOTIFICATION_ID) } }
    if (signal || !saved) emit(STATE_CHANGED)
    return saved
  }

  private fun emit(event: String, payload: Map<String, Any?>? = null) {
    listeners.forEach { runCatching { it(event, payload) } }
  }

  companion object {
    const val STATE_CHANGED = "onPushStateChanged"
    const val OPENED = "onPushOpen"
    const val FOREGROUND_EVENT = "onPushForegroundEvent"
    private const val CHANNEL_ID = "cetus_push"
    private const val MILESTONE_CHANNEL = "cetus_bot_milestone"
    private const val OPEN_AUTHORITY = "push-open"
    private const val NOTIFICATION_ID = 6846
    @Volatile private var instance: CetusPushNotifications? = null

    fun get(context: Context): CetusPushNotifications = instance ?: synchronized(this) {
      instance ?: CetusPushNotifications(context.applicationContext).also { instance = it }
    }

    private fun tag(deliveryId: String) = "cetus-push:$deliveryId"
  }
}
